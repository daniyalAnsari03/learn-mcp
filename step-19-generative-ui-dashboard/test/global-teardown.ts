// Drops the test run's own Postgres database (created in vitest.config.ts)
// when the run ends, so nothing is left behind on the server.
import { dropTestDatabase } from "./db-setup.ts";

export default function setup() {
  return async function teardown() {
    const url = process.env.LEARN_MCP_TEST_DB_URL;
    if (url) await dropTestDatabase(url);
  };
}
