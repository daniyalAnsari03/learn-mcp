// The edge between the Worker and Neon. The ONLY file that opens a database
// connection, and the only one that touches the Hyperdrive binding. Business
// logic (sales.ts, orders.ts, designs.ts, schema-info.ts) only gets something
// it can call .query() on, so it never knows about Cloudflare.
//
// How a tool reaches the database:
//   tool -> forTenant(ctx, fn) -> Hyperdrive (pooled) -> Neon branch step-06
// Hyperdrive logs in as stockroom_worker, a role with no BYPASSRLS, so every
// row-level security policy applies to everything this file runs.

import { env } from "cloudflare:workers";
import pg from "pg";
import { assertSafeId } from "./tenant";

/** Anything we can run SQL on: a pg Client in production and in tests. */
export type Queryable = Pick<pg.ClientBase, "query">;

/** What forTenant needs to know about the caller: only the verified company. */
export type TenantContext = { orgId: string };

export type TenantOptions = {
  /** READ ONLY: Postgres itself refuses any write, so a read tool can never change data. */
  readOnly?: boolean;
};

/**
 * The one way a tool reaches the database. It:
 *   1. opens ONE connection (Hyperdrive keeps the real pool, so this is cheap),
 *   2. BEGINs a transaction,
 *   3. sets the company for THIS transaction only:
 *        set_config('app.tenant_id', $1, true)   -- true = local to the transaction
 *      The company is a parameter ($1), never pasted into the SQL text, and it
 *      comes from the verified token (ctx.orgId), never from tool input,
 *   4. runs the tool's queries, then COMMITs (or ROLLBACKs on any error),
 *   5. always closes the connection.
 *
 * Because the setting is transaction-local, it disappears at COMMIT. The next
 * request that gets the same pooled connection starts with NO company, and the
 * policies then show it no rows at all (they fail closed). A session-level
 * `SET app.tenant_id` would instead stay on the pooled connection and leak
 * into the next company's request (book lesson 19.9).
 */
export async function forTenant<T>(ctx: TenantContext, fn: (db: Queryable) => Promise<T>, options: TenantOptions = {}): Promise<T> {
  const orgId = assertSafeId("orgId", ctx.orgId);
  const client = new pg.Client({ connectionString: env.HYPERDRIVE.connectionString, statement_timeout: 10_000 });
  // Without a listener, a dropped connection would surface as an unhandled
  // error and crash the request. With it, the query fails cleanly. Only the
  // error code is logged: pg messages can quote row values.
  client.on("error", (error) => console.error("[db] connection error", (error as { code?: string }).code ?? error.name));
  try {
    await client.connect();
    await client.query(options.readOnly ? "BEGIN READ ONLY" : "BEGIN");
    try {
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      const result = await fn(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    }
  } finally {
    await client.end().catch(() => {});
  }
}
