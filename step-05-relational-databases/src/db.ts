// The edge between the Worker and Neon. The only file that opens a database
// connection. Business logic (sales.ts, designs.ts, schema-info.ts) only gets
// something it can call .query() on, so it never knows about Cloudflare.

import pg from "pg";

/** Anything we can run SQL on: a pg Client in production and in tests. */
export type Queryable = Pick<pg.ClientBase, "query">;

/**
 * Opens ONE connection for this request, runs `work` inside a READ ONLY
 * transaction, and always closes the connection. Nothing is kept in the
 * Worker's memory between requests.
 *
 * READ ONLY means Postgres itself refuses any INSERT, UPDATE or DELETE here,
 * so even a mistake in a query cannot change data through these tools.
 */
export async function withReadOnlyDatabase<T>(connectionString: string, work: (db: Queryable) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString, statement_timeout: 10_000 });
  // Without a listener, a dropped connection would surface as an unhandled
  // error and crash the request. With it, we log and the query fails cleanly.
  client.on("error", (error) => console.error("[db] connection error", error.message));
  try {
    await client.connect();
    await client.query("BEGIN READ ONLY");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } finally {
    await client.end().catch(() => {});
  }
}
