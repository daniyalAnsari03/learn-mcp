// npm run set-tier -- <orgId> shared
// npm run set-tier -- <orgId> dedicated HYPERDRIVE_TENANT_ENTERPRISE [PROD_DATABASE_URL]
// Writes the company's row in the SHARED database's tenants table, as the
// owner, with the company set for the transaction (like every other write).
// The Worker caches the tier for up to 60 seconds, so allow a minute.
// Moving a company does NOT copy its data: seed or copy it into the new database first.
import pg from "pg";
import { describeTarget, readDevVar } from "./migrate-lib.ts";

const [orgId, tier, third, fourth] = process.argv.slice(2);
// shared:    <orgId> shared [KEY]          dedicated: <orgId> dedicated <BINDING> [KEY]
const binding = tier === "dedicated" ? third : undefined;
const key = (tier === "dedicated" ? fourth : third) ?? "PROD_DATABASE_URL";
if (!orgId || (tier !== "shared" && tier !== "dedicated") || (tier === "dedicated" && !binding)) {
  console.error("Usage: npm run set-tier -- <orgId> shared | dedicated HYPERDRIVE_TENANT_<NAME> [KEY]");
  process.exit(1);
}
if (!/^[A-Z0-9_]+$/.test(key)) throw new Error("Pass the NAME of a .dev.vars key, not a connection string.");
const url = readDevVar(key);
if (!url) throw new Error("Owner connection string not found in .dev.vars");
const client = new pg.Client({ connectionString: url });
client.on("error", () => {});
await client.connect();
try {
  await client.query("BEGIN");
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
  await client.query(
    `INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, $2, $3)
     ON CONFLICT (org_id) DO UPDATE SET tier = $2, database_binding = $3, updated_at = now()`,
    [orgId, tier, tier === "dedicated" ? binding : null],
  );
  await client.query("COMMIT");
  console.log(`Company ${orgId} is now ${tier}${tier === "dedicated" ? ` (${binding})` : ""} in ${describeTarget(url)}.`);
} finally {
  await client.end();
}
