import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const mode = process.argv[2];
if (mode !== "production" && mode !== "staging") {
  throw new Error("Select production or staging.");
}
const key = mode === "staging" ? "STEP20_STAGING_AUTH_DB_ID" : "STEP20_AUTH_DB_ID";
const id = mode === "production" ? "b9e63ad6-f296-421c-95d8-fc7371f7bc56" : process.env[key];
if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) {
  throw new Error("Set " + key + " to the Step 20 D1 database ID.");
}
const cli = resolve("node_modules/cf/bin/cf");
execFileSync(process.execPath, [cli, "d1", "migrations", "apply", id, "--dir", "migrations", "--mode", mode], { stdio: "inherit" });
