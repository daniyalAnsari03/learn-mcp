// Runs in Node (not in the Worker) when `npm test` starts.
// The test run OWNS its database: it creates a brand-new, empty database on
// the server in TEST_DATABASE_URL, applies db/migrations with the real
// migration runner, and drops the database again at the end. So every run
// starts from the same state, and tests hit real Postgres, not a mock: a
// mock cannot catch a wrong SQL statement, and cannot test row-level security.
//
// Step 6: the run also creates its OWN login role (a member of stockroom_app,
// NOBYPASSRLS, random password) and the Worker under test connects as it,
// exactly like stockroom_worker in production. The role is dropped at the end.

import { randomBytes } from "node:crypto";
import pg from "pg";
import { connectionAs, dropLoginRole, ensureLoginRole, migrate, readDevVar } from "../scripts/migrate-lib.ts";

export type TestDatabase = {
  /** Step 7: a SECOND database, the dedicated ("enterprise") tenant's own, with the same migrations. */
  dedicatedOwnerUrl: string;
  dedicatedAppUrl: string;
  /** Owner connection (neondb_owner, has BYPASSRLS): seeding and the query check only. */
  ownerUrl: string;
  /** Least-privilege connection (member of stockroom_app, NOBYPASSRLS): what the Worker uses. */
  appUrl: string;
  /** The run's own login role. */
  appRole: string;
};

// Letters, digits and "_" only, so the name is safe to put in CREATE/DROP DATABASE.
const TEST_DB_NAME = /^learn_mcp_test_\d+_\d+(_ent)?$/;

function serverUrl(): string {
  const url = readDevVar("TEST_DATABASE_URL");
  if (!url) {
    throw new Error(
      "TEST_DATABASE_URL is not set. Add it to .dev.vars (see .dev.vars.example): a Postgres server where the test run may CREATE DATABASE, such as your Neon dev branch.",
    );
  }
  return url;
}

async function admin<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

export async function createTestDatabase(): Promise<TestDatabase> {
  const server = serverUrl();
  const name = `learn_mcp_test_${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
  await admin(server, (c) => c.query(`CREATE DATABASE ${name}`));
  const url = new URL(server);
  url.pathname = `/${name}`;
  const ownerUrl = url.toString();
  const dedicatedName = `${name}_ent`;
  await admin(server, (c) => c.query(`CREATE DATABASE ${dedicatedName}`));
  url.pathname = `/${dedicatedName}`;
  const dedicatedOwnerUrl = url.toString();
  const appRole = `${name}_app`;
  try {
    // The SAME numbered migrations on both tenant databases.
    await migrate(ownerUrl);
    await migrate(dedicatedOwnerUrl);
    const password = randomBytes(24).toString("hex");
    // One login role for the run: roles belong to the whole server, and the
    // migrations granted stockroom_app its rights inside BOTH databases.
    await ensureLoginRole(ownerUrl, appRole, password);
    return {
      ownerUrl,
      appUrl: connectionAs(ownerUrl, appRole, password),
      appRole,
      dedicatedOwnerUrl,
      dedicatedAppUrl: connectionAs(dedicatedOwnerUrl, appRole, password),
    };
  } catch (error) {
    await dropTestDatabase(ownerUrl);
    throw error;
  }
}

/** Drops a database this test run created, and its login role. Refuses any other name. */
export async function dropTestDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  if (!TEST_DB_NAME.test(name)) throw new Error(`Refusing to drop ${name}: not a test database`);
  if (name.endsWith("_ent")) throw new Error("Drop the run by its shared database name");
  await admin(serverUrl(), async (c) => {
    await c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await c.query(`DROP DATABASE IF EXISTS ${name}_ent WITH (FORCE)`);
  });
  await dropLoginRole(serverUrl(), `${name}_app`);
}
