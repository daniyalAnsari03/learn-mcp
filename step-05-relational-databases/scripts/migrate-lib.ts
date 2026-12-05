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
