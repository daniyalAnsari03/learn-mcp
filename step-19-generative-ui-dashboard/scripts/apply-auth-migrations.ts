import { execFileSync } from "node:child_process";
import { resolve } from "node:path";

const mode = process.argv[2];
if (mode !== "production" && mode !== "staging") {
  throw new Error("Select production or staging.");
}
const key = mode === "staging" ? "STEP19_STAGING_AUTH_DB_ID" : "STEP19_AUTH_DB_ID";
const id = mode === "production" ? "61dddaf0-7415-4091-91d5-cfab8099e98b" : process.env[key];
if (!id || !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) {
  throw new Error("Set " + key + " to the Step 19 D1 database ID.");
}
const cli = resolve("node_modules/cf/bin/cf");
execFileSync(process.execPath, [cli, "d1", "migrations", "apply", id, "--dir", "migrations", "--mode", mode], { stdio: "inherit" });
