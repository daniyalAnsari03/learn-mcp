// npm run setup-company -- <orgId> a|b [shared|dedicated] [production|staging]
// After a user signs in to the deployed step-18 server for the first time,
// gives their (new, empty) company everything needed to test step 8:
//   shared:    sales data + policies + product embeddings in the shared database
//   dedicated: the tenants row points at HYPERDRIVE_TENANT_ENTERPRISE, and the
//              sales data, policies and embeddings go into the enterprise database
// Step 18: the last argument picks the environment's Neon branch. production
// (the default) uses PROD_/ENTERPRISE_DATABASE_URL (branch step-18); staging
// uses STAGING_PROD_/STAGING_ENTERPRISE_DATABASE_URL (branch step-18-staging).
// Find the orgId with:
//   npx wrangler d1 execute learn-mcp-step-18-auth --remote --command "SELECT id, name FROM organization"
//   npx wrangler d1 execute learn-mcp-step-18-staging-auth --remote --env staging --command "SELECT id, name FROM organization"
import { execFileSync } from "node:child_process";

const [orgId, company, tier = "shared", target = "production"] = process.argv.slice(2);
if (
  !orgId ||
  !/^[A-Za-z0-9_-]{1,128}$/.test(orgId) ||
  (company !== "a" && company !== "b") ||
  (tier !== "shared" && tier !== "dedicated") ||
  (target !== "production" && target !== "staging")
) {
  console.error("Usage: npm run setup-company -- <orgId> a|b [shared|dedicated] [production|staging]");
  process.exit(1);
}
const prefix = target === "staging" ? "STAGING_" : "";
const sharedKey = `${prefix}PROD_DATABASE_URL`;
const key = tier === "dedicated" ? `${prefix}ENTERPRISE_DATABASE_URL` : sharedKey;
const run = (script: string, args: string[]) =>
  execFileSync(process.execPath, ["--experimental-strip-types", `scripts/${script}.ts`, ...args], { stdio: "inherit" });

if (tier === "dedicated") run("set-tier", [orgId, "dedicated", "HYPERDRIVE_TENANT_ENTERPRISE", sharedKey]);
run("seed", [orgId, key]);
run("embed", [orgId, company, key]);
console.log(`Company ${orgId} is ready on ${target} (${tier}, policies of company ${company.toUpperCase()}). The Worker caches the tier for up to 60 seconds.`);
