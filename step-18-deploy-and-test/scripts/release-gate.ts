// npm run release:gate
//
// Step 18: the RELEASE GATE that runs in CI before the production approval
// (.github/workflows/step-18-ci.yml). It blocks the release (exit 1) when the
// eval pass rate drops below the minimum in evals/gate.json.
//
// Two modes, chosen by what is available:
//   AUTOMATED  ANTHROPIC_API_KEY, EVALS_SERVER_URL (staging /mcp) and
//              EVALS_ACCESS_TOKEN are set (CI secrets or .dev.vars): runs the
//              step 17 eval script (scripts/evals.ts) against STAGING, then
//              grades evals/results-automated.md.
//   MANUAL     any of them is missing (today: no Claude API credits): grades
//              the latest manual pass in evals/results-manual.md, per client.
//              The output says MANUAL so nobody mistakes it for a fresh run.
//
// Never prints a key or a token.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { gateVerdict, passRateFromAutomated, passRateFromManual, type PassRate } from "./eval-lib.ts";
import { readDevVar } from "./migrate-lib.ts";

type Gate = {
  automated: { min_pass_rate: number };
  manual: { file: string; min_pass_rate: number; baseline: string };
};

const stepDir = path.join(import.meta.dirname, "..");
const gate = JSON.parse(readFileSync(path.join(stepDir, "evals", "gate.json"), "utf8")) as Gate;

const haveAutomated = ["ANTHROPIC_API_KEY", "EVALS_SERVER_URL", "EVALS_ACCESS_TOKEN"].every((k) => Boolean(readDevVar(k)));

let rates: Record<string, PassRate>;
let minRate: number;
if (haveAutomated) {
  console.log("Release gate: AUTOMATED mode, running the eval set against staging...");
  // Remove the last results first (review fix B1), so the gate can only ever
  // grade a file written by THIS run, never an old one left in the folder.
  const resultsFile = path.join(stepDir, "evals", "results-automated.md");
  rmSync(resultsFile, { force: true });
  const run = spawnSync(process.execPath, ["--experimental-strip-types", path.join(stepDir, "scripts", "evals.ts")], {
    cwd: stepDir,
    stdio: "inherit",
  });
  if (run.status !== 0) {
    console.error("Release gate: CLOSED. The eval script itself failed, so there is no pass rate to trust.");
    process.exit(1);
  }
  if (!existsSync(resultsFile)) {
    console.error("Release gate: CLOSED. The eval script wrote no results, so there is no pass rate to trust.");
    process.exit(1);
  }
  const markdown = readFileSync(resultsFile, "utf8");
  rates = { automated: passRateFromAutomated(markdown) };
  minRate = gate.automated.min_pass_rate;
} else {
  console.log("Release gate: MANUAL mode (no ANTHROPIC_API_KEY / EVALS_SERVER_URL / EVALS_ACCESS_TOKEN).");
  console.log(`Grading the manual pass in ${gate.manual.file}. Baseline: ${gate.manual.baseline}`);
  const markdown = readFileSync(path.join(stepDir, gate.manual.file), "utf8");
  const manual = passRateFromManual(markdown);
  rates = { "claude (final)": manual.claude, "chatgpt (final)": manual.chatgpt };
  minRate = gate.manual.min_pass_rate;
}

const verdict = gateVerdict(rates, minRate);
for (const line of verdict.lines) console.log(line);
if (!verdict.open) {
  console.error("Release gate: CLOSED. The pass rate dropped; fix the tool descriptions or the server, then run again.");
  process.exit(1);
}
console.log("Release gate: OPEN.");
