// Used ONLY by `npx auth generate` to learn the table layout the plugins
// need. It never runs in the Worker. An empty in-memory SQLite database
// stands in for D1 (both are SQLite), so nothing real is touched.
import { DatabaseSync } from "node:sqlite";
import { createAuth } from "../src/auth";

export const auth = createAuth({
  AUTH_DB: new DatabaseSync(":memory:") as unknown as D1Database,
  BETTER_AUTH_SECRET: "schema-generation-only-not-a-secret-0000000",
  BETTER_AUTH_URL: "https://learn-mcp-step-13.daniyal-fde2.workers.dev",
} as Env);
