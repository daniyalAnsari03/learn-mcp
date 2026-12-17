// Run by the learner once, after the build passes. A new Worker cannot
// receive secrets via "cf workers secrets update" before it exists.
import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { writeFileSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { tmpdir } from "node:os";

const cli = resolve("node_modules/cf/bin/cf");
const worker = "learn-mcp-step-20";
const workers = execFileSync(process.execPath, [cli, "workers", "list", "--per-page", "100"], { encoding: "utf8" });
const scripts: { name: string }[] = JSON.parse(workers);
if (!scripts.some(script => script.name === "learn-mcp-step-18") || scripts.length >= 100) {
  throw new Error("Verify the Step 18 account and the complete Worker list before deployment.");
}
if (scripts.some(script => script.name === worker)) {
  throw new Error("Step 20 already exists. Use npm run deploy to preserve its secrets.");
}
const filename = resolve(tmpdir(), "stockroom-" + randomBytes(16).toString("hex") + ".json");
writeFileSync(filename, JSON.stringify({
  BETTER_AUTH_SECRET: randomBytes(48).toString("hex"),
  CONFIRM_STATE_KEY: randomBytes(48).toString("hex"),
  // Step 20: placeholders only. They switch upgrades off (the server accepts
  // only sk_test_ keys) and make every webhook fail its signature check, until
  // the learner sets the real test values with `npx cf workers secrets update`.
  STRIPE_SECRET_KEY: "not-set",
  STRIPE_WEBHOOK_SECRET: "not-set",
}), { flag: "wx", mode: 0o600 });
try {
  execFileSync(process.execPath, [cli, "deploy", "--prebuilt", "--secrets-file", filename], { stdio: "inherit" });
} finally {
  unlinkSync(filename);
}
