// npm run setup-company -- <orgId> a|b [dedicated]
// After a user signs in to the deployed step-08 server for the first time,
// gives their (new, empty) company everything needed to test step 8:
//   shared:    sales data + policies + product embeddings in the shared database
//   dedicated: the tenants row points at HYPERDRIVE_TENANT_ENTERPRISE, and the
//              sales data, policies and embeddings go into the enterprise database
// Find the orgId with:
//   npx wrangler d1 execute learn-mcp-step-08-auth --remote --command "SELECT id, name FROM organization"
import { execFileSync } from "node:child_process";

const [orgId, company, tier = "shared"] = process.argv.slice(2);
if (!orgId || !/^[A-Za-z0-9_-]{1,128}$/.test(orgId) || (company !== "a" && company !== "b") || (tier !== "shared" && tier !== "dedicated")) {
  console.error("Usage: npm run setup-company -- <orgId> a|b [shared|dedicated]");
  process.exit(1);
}
const key = tier === "dedicated" ? "ENTERPRISE_DATABASE_URL" : "PROD_DATABASE_URL";
const run = (script: string, args: string[]) =>
  execFileSync(process.execPath, ["--experimental-strip-types", `scripts/${script}.ts`, ...args], { stdio: "inherit" });

if (tier === "dedicated") run("set-tier", [orgId, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE", "PROD_DATABASE_URL"]);
run("seed", [orgId, key]);
run("embed", [orgId, company, key]);
console.log(`Company ${orgId} is ready (${tier}, policies of company ${company.toUpperCase()}). The Worker caches the tier for up to 60 seconds.`);
