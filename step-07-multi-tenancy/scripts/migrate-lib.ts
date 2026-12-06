// The migration runner. Plain Node code (it never runs inside the Worker):
// `npm run migrate` uses it, and so does the test setup, so tests build their
// database with exactly the same SQL files as production.
//
// How it works:
//   1. A table public.schema_migrations remembers which files already ran.
//   2. Files in db/migrations/ run in name order (0001_, 0002_, ...).
//   3. Each new file runs inside its own transaction, together with the row
//      that records it. If the SQL fails, nothing from that file is kept.
//   4. A file that already ran is never run again. If its content changed
//      since, we stop: change the schema with a NEW numbered file instead.

import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import pg from "pg";

export const MIGRATIONS_DIR = path.join(import.meta.dirname, "..", "db", "migrations");

export type MigrationFile = { name: string; sql: string; checksum: string };

/** All .sql files in the folder, in name order. Names must start with 4 digits. */
export function readMigrations(dir = MIGRATIONS_DIR): MigrationFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((name) => {
      if (!/^\d{4}_[a-z0-9_]+\.sql$/.test(name)) throw new Error(`Migration file name must look like 0001_name.sql: ${name}`);
      // Windows line endings are turned into "\n" so the checksum is the same on every computer.
      const sql = readFileSync(path.join(dir, name), "utf8").replace(/\r\n/g, "\n");
      return { name, sql, checksum: createHash("sha256").update(sql).digest("hex") };
    });
}

/** Applies every migration that has not run yet. Returns the names it applied. */
export async function migrate(connectionString: string, dir = MIGRATIONS_DIR, log: (line: string) => void = () => {}): Promise<string[]> {
  const client = new pg.Client({ connectionString });
  client.on("error", (error) => log(`database connection error: ${error.message}`));
  await client.connect();
  try {
    await client.query(`CREATE TABLE IF NOT EXISTS public.schema_migrations (
      name text PRIMARY KEY,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`);
    // Only one runner at a time: a second `npm run migrate` waits here.
    await client.query("SELECT pg_advisory_lock(5050505)");
    const done = new Map(
      (await client.query<{ name: string; checksum: string }>("SELECT name, checksum FROM public.schema_migrations")).rows.map((r) => [r.name, r.checksum]),
    );
    const applied: string[] = [];
    for (const file of readMigrations(dir)) {
      const previous = done.get(file.name);
      if (previous !== undefined) {
        if (previous !== file.checksum) {
          throw new Error(`${file.name} was changed after it ran. Never edit a migration that ran: add a new numbered file instead.`);
        }
        continue;
      }
      log(`applying ${file.name}`);
      await client.query("BEGIN");
      try {
        await client.query(file.sql);
        await client.query("INSERT INTO public.schema_migrations (name, checksum) VALUES ($1, $2)", [file.name, file.checksum]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw new Error(`${file.name} failed, nothing from it was kept: ${(error as Error).message}`);
      }
      applied.push(file.name);
    }
    return applied;
  } finally {
    await client.end();
  }
}

/**
 * Reads one value from the git-ignored .dev.vars file (KEY=value lines), so
 * the connection string never has to be typed on the command line, where it
 * would be saved in the shell history. A real environment variable wins.
 */
export function readDevVar(key: string, file = path.join(import.meta.dirname, "..", ".dev.vars")): string | undefined {
  if (process.env[key]) return process.env[key];
  let text: string;
  try {
    text = readFileSync(file, "utf8");
  } catch {
    return undefined;
  }
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/.exec(line);
    if (match && match[1] === key) return match[2]!.replace(/^["']|["']$/g, "");
  }
  return undefined;
}

/** The host only, for log lines: never print the password. */
export function describeTarget(connectionString: string): string {
  const url = new URL(connectionString);
  return `${url.hostname}${url.pathname}`;
}

// ---------------------------------------------------------------------------
// The login role the Worker uses (step 6).
//
// Migration 0005 creates stockroom_app: a NOLOGIN group with the grants.
// The Worker logs in as a separate LOGIN role that is a member of it, so the
// password lives only in .dev.vars and in the Hyperdrive config, never in git.

/** The group role from migration 0005 that carries the server's grants. */
export const APP_GROUP_ROLE = "stockroom_app";
/** The login role Hyperdrive connects as. */
export const WORKER_ROLE = "stockroom_worker";

const ROLE_NAME = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * Creates (or updates) a LOGIN role that is a member of stockroom_app, with
 * NOBYPASSRLS and nothing else. Run as the owner. Postgres builds the
 * statement itself with format(%I, %L), so the name and password are quoted
 * correctly and can never break out of the statement.
 */
export async function ensureLoginRole(ownerUrl: string, role: string, password: string): Promise<void> {
  if (!ROLE_NAME.test(role)) throw new Error(`Bad role name: ${role}`);
  if (password.length < 24) throw new Error("The role password must be at least 24 characters.");
  const client = new pg.Client({ connectionString: ownerUrl });
  client.on("error", () => {});
  await client.connect();
  try {
    const exists = (await client.query("SELECT 1 FROM pg_roles WHERE rolname = $1", [role])).rows.length > 0;
    // A new role gets these attributes; an existing one only gets a new password.
    const statement = exists
      ? "ALTER ROLE %I WITH PASSWORD %L"
      : "CREATE ROLE %I WITH LOGIN NOCREATEDB NOCREATEROLE NOBYPASSRLS INHERIT PASSWORD %L";
    const { rows } = await client.query<{ sql: string }>(`SELECT format('${statement}', $1::text, $2::text) AS sql`, [role, password]);
    await client.query(rows[0]!.sql);
    const grant = await client.query<{ sql: string }>("SELECT format('GRANT %I TO %I', $1::text, $2::text) AS sql", [APP_GROUP_ROLE, role]);
    await client.query(grant.rows[0]!.sql);
    // Never trust that it went as planned: read the attributes back.
    const check = await client.query<{ ok: boolean }>(
      `SELECT NOT (rolbypassrls OR rolsuper OR rolcreaterole OR rolcreatedb) AND rolcanlogin
              AND NOT pg_has_role(rolname, 'neon_superuser', 'MEMBER') AS ok
       FROM pg_roles WHERE rolname = $1`,
      [role],
    );
    if (!check.rows[0]?.ok) throw new Error(`${role} has BYPASSRLS or admin rights (was it made in the Neon Console?). Drop it and run this again.`);
  } finally {
    await client.end();
  }
}

/** Drops a login role (tests only clean up their own). */
export async function dropLoginRole(ownerUrl: string, role: string): Promise<void> {
  if (!ROLE_NAME.test(role)) throw new Error(`Bad role name: ${role}`);
  const client = new pg.Client({ connectionString: ownerUrl });
  client.on("error", () => {});
  await client.connect();
  try {
    const { rows } = await client.query<{ sql: string }>("SELECT format('DROP ROLE IF EXISTS %I', $1::text) AS sql", [role]);
    await client.query(rows[0]!.sql);
  } finally {
    await client.end();
  }
}

/** The same server and database as `ownerUrl`, but logged in as another role. */
export function connectionAs(ownerUrl: string, role: string, password: string): string {
  const url = new URL(ownerUrl);
  url.username = role;
  url.password = password;
  return url.toString();
}
