// The edge between the Worker and Neon. The ONLY file that opens a database
// connection, and the only one that touches the Hyperdrive binding. Business
// logic (sales.ts, orders.ts, designs.ts, schema-info.ts) only gets something
// it can call .query() on, so it never knows about Cloudflare.
//
// How a tool reaches the database (step 7: through the TENANT ROUTER):
//   tool -> forTenant(ctx, fn) -> connectionFor(ctx)
//        -> shared tier:    HYPERDRIVE                 -> shared Neon database (RLS)
//        -> dedicated tier: HYPERDRIVE_TENANT_<NAME>   -> that company's own database (RLS too)
// Every Hyperdrive config logs in as stockroom_worker, a role with no
// BYPASSRLS, so every row-level security policy applies to everything here.
// Tools never know which tier they are on: they only ever call forTenant.

import { env } from "cloudflare:workers";
import pg from "pg";
import { errorType, logEvent, withSpan } from "./observability";
import { assertSafeId, DEDICATED_BINDING, type Tier } from "./tenant";

/** Anything we can run SQL on: a pg Client in production and in tests. */
export type Queryable = Pick<pg.ClientBase, "query">;

/** What forTenant needs to know about the caller: the verified company, and where its data lives. */
export type RouteContext = { orgId: string; tier: Tier; databaseBinding: string | null; requestId?: string };

/**
 * THE TENANT ROUTER: the only place that turns a tenant context into a
 * database connection. It never falls back: a dedicated company whose binding
 * is missing gets an error, never the shared database.
 */
export function connectionFor(ctx: RouteContext): { binding: string; connectionString: string } {
  if (ctx.tier === "shared") {
    if (ctx.databaseBinding !== null) throw new Error("A shared company has no database binding");
    return { binding: "HYPERDRIVE", connectionString: env.HYPERDRIVE.connectionString };
  }
  const binding = ctx.databaseBinding;
  if (!binding || !DEDICATED_BINDING.test(binding)) throw new Error("Dedicated company without a valid database binding");
  const hyperdrive = (env as unknown as Record<string, Hyperdrive | undefined>)[binding];
  if (!hyperdrive || typeof hyperdrive.connectionString !== "string") throw new Error(`No Hyperdrive binding ${binding} in this Worker`);
  return { binding, connectionString: hyperdrive.connectionString };
}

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
export async function forTenant<T>(ctx: RouteContext, fn: (db: Queryable) => Promise<T>, options: TenantOptions = {}): Promise<T> {
  const orgId = assertSafeId("orgId", ctx.orgId);
  const { binding, connectionString } = connectionFor(ctx);
  const readOnly = options.readOnly === true;
  const started = Date.now();
  // Step 17: the whole transaction is one "neon.transaction" span of the
  // request's trace, and one structured log line says which database this
  // company's queries reached, how long it took and (on failure) the error
  // TYPE. Never rows, never SQL.
  const logged = (outcome: "ok" | "error", error?: unknown) =>
    logEvent(
      {
        event: "db_transaction",
        org_id: orgId,
        request_id: ctx.requestId,
        db_binding: binding,
        read_only: readOnly,
        outcome,
        error_type: error === undefined ? undefined : errorType(error),
        duration_ms: Date.now() - started,
      },
      outcome === "error" ? "warn" : "info",
    );
  return withSpan("neon.transaction", { "db.binding": binding, "db.read_only": readOnly, org_id: orgId }, async () => {
    const client = new pg.Client({ connectionString, statement_timeout: 10_000 });
    // Without a listener, a dropped connection would surface as an unhandled
    // error and crash the request. With it, the query fails cleanly. Only the
    // error type is logged: pg messages can quote row values.
    // Step 17: closing the socket ourselves (client.end below) makes pg emit
    // errors too. Those are expected, not faults: logging them at error level
    // filled the dashboard with false errors on every request. So errors that
    // arrive AFTER we start closing are ignored; a real drop mid-request still
    // logs at error level.
    let closing = false;
    client.on("error", (error) => {
      if (closing) return;
      logEvent({ event: "db_connection_error", org_id: orgId, db_binding: binding, error_type: errorType(error) }, "error");
    });
    try {
      await client.connect();
      await client.query(readOnly ? "BEGIN READ ONLY" : "BEGIN");
      try {
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
        const result = await fn(client);
        await client.query("COMMIT");
        logged("ok");
        return result;
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw error;
      }
    } catch (error) {
      logged("error", error);
      throw error;
    } finally {
      closing = true;
      await client.end().catch(() => {});
    }
  });
}
