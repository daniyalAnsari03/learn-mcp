// npm run explain -- [orgId] [KEY]
// Shows with EXPLAIN ANALYZE whether search_sales_policy's query uses the HNSW
// index, as the same least-privilege role the Worker uses (stockroom_worker,
// so row-level security applies) with the company set for the transaction.
// Read only: the transaction is rolled back.
import pg from "pg";
import { testVector, toVector } from "../src/embedding.ts";
import { SEARCH_PASSAGES_SQL } from "../src/search.ts";
import { WORKER_ROLE, connectionAs, describeTarget, readDevVar } from "./migrate-lib.ts";

const [orgId = "stockroom-demo", key = "PROD_DATABASE_URL"] = process.argv.slice(2);
const owner = readDevVar(key);
const password = readDevVar("WORKER_DB_PASSWORD");
if (!owner || !password || !/^[A-Za-z0-9_-]{1,128}$/.test(orgId)) throw new Error("Usage: npm run explain -- [orgId] [KEY]; needs WORKER_DB_PASSWORD");
const client = new pg.Client({ connectionString: connectionAs(owner, WORKER_ROLE, password) });
client.on("error", () => {});
await client.connect();
try {
  await client.query("BEGIN READ ONLY");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  const count = (await client.query("SELECT count(*)::int AS n FROM policy_passages")).rows[0].n;
  // Any vector will do for a plan; the model name filter matches the stored rows.
  const model = (await client.query("SELECT embedding_model FROM policy_passages LIMIT 1")).rows[0]?.embedding_model ?? "none";
  const params = [orgId, toVector(testVector("discount")), model, 3];
  const show = async (label: string) => {
    const plan = await client.query(`EXPLAIN (ANALYZE, COSTS OFF, TIMING ON) ${SEARCH_PASSAGES_SQL}`, params);
    console.log(`\n${label}`);
    // The 1,024-number vector is shortened so the plan stays readable.
    for (const row of plan.rows) console.log(`  ${String(row["QUERY PLAN"]).replace(/'\[[^\]]{200,}\]'/g, "'[1024 numbers]'")}`);
  };
  console.log(`${describeTarget(owner)}: company ${orgId} sees ${count} passages (model ${model}).`);
  await show("As the planner chooses:");
  await client.query("SET LOCAL enable_seqscan = off");
  await client.query("SET LOCAL hnsw.iterative_scan = strict_order");
  await show("With sequential scans discouraged (to see the index plan):");
  await client.query("ROLLBACK");
} finally {
  await client.end();
}
