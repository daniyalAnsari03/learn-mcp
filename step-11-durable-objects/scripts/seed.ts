// npm run seed -- <orgId>   (runs as the owner and sets the company per transaction, see src/seed.ts)
// Copies the demo company's sample sales into YOUR company, so your signed-in
// account sees data. Find your company id after you sign in once, with:
//   npx wrangler d1 execute learn-mcp-step-11-auth --remote --command "SELECT id, name FROM organization"
// Add PROD_DATABASE_URL as a second argument to seed the deployed branch.
import pg from "pg";
import { describeTarget, readDevVar } from "./migrate-lib.ts";
import { copyDemoSales } from "../src/seed.ts";

const [orgId, key = "DATABASE_URL"] = process.argv.slice(2);
if (!orgId) {
  console.error("Usage: npm run seed -- <orgId> [PROD_DATABASE_URL]");
  process.exit(1);
}
const url = readDevVar(key);
if (!url) {
  console.error(`${key} is not set in .dev.vars.`);
  process.exit(1);
}
const client = new pg.Client({ connectionString: url });
client.on("error", (error) => console.error("database connection error:", error.message));
await client.connect();
try {
  const result = await copyDemoSales(client, orgId);
  console.log(`Seeded ${describeTarget(url)}: ${result.orders} orders and ${result.lines} order lines for company ${orgId}.`);
} finally {
  await client.end();
}
