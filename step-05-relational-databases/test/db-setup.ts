// Runs in Node (not in the Worker) when `npm test` starts.
// The test run OWNS its database: it creates a brand-new, empty database on
// the server in TEST_DATABASE_URL, applies db/migrations with the real
// migration runner, and drops the database again at the end. So every run
// starts from the same state, and tests hit real Postgres, not a mock: a
// mock cannot catch a wrong SQL statement.

import pg from "pg";
import { migrate, readDevVar } from "../scripts/migrate-lib.ts";

export type TestDatabase = { url: string };

// Letters, digits and "_" only, so the name is safe to put in CREATE/DROP DATABASE.
const TEST_DB_NAME = /^learn_mcp_test_\d+_\d+$/;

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
  try {
    await migrate(url.toString());
  } catch (error) {
    await dropTestDatabase(url.toString());
    throw error;
  }
  return { url: url.toString() };
}

/** Drops a database this test run created. Refuses any other name. */
export async function dropTestDatabase(url: string): Promise<void> {
  const name = new URL(url).pathname.slice(1);
  if (!TEST_DB_NAME.test(name)) throw new Error(`Refusing to drop ${name}: not a test database`);
  await admin(serverUrl(), (c) => c.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`));
}
