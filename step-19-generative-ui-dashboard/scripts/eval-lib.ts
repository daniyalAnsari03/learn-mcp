// Step 17: the pure part of the eval set (no network, no Node APIs), so the
// same code grades the automated run (scripts/evals.ts) and is unit-tested in
// the Workers runtime (test/evals.test.ts).

/** One realistic request and what a good model should do with it. */
export type EvalPrompt = {
  id: string;
  who: "manager" | "staff";
  prompt: string;
  /** The tool the model should call first. */
  expected_tool: string;
  /** Only these fields are checked; other fields may be anything. */
  expected_args: Record<string, unknown>;
  /** Other tools that are also a reasonable first call. */
  also_ok: string[];
  /** The ui:// widget the client should show, or null for a text answer. */
  widget: string | null;
  /** true: safe to run against the real server (reads only). */
  read_only: boolean;
};

export type EvalFile = { about: string; today: string; prompts: EvalPrompt[] };

/** What the model chose: its first tool call, or null when it called none. */
export type Choice = { name: string; input: unknown } | null;

export type Grade = { pass: boolean; reason: string };

function same(expected: unknown, actual: unknown): boolean {
  if (typeof expected === "string" && typeof actual === "string") {
    // "Clifton Mart" and "clifton mart" ask for the same thing.
    return expected.trim().toLowerCase() === actual.trim().toLowerCase();
  }
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && expected.length === actual.length && expected.every((e, i) => same(e, actual[i]));
  }
  if (expected && typeof expected === "object") return argsMatch(expected as Record<string, unknown>, actual);
  return expected === actual;
}

/** true when every expected field is in `actual` with the same value (extra fields are fine). */
export function argsMatch(expected: Record<string, unknown>, actual: unknown): boolean {
  if (!actual || typeof actual !== "object" || Array.isArray(actual)) return Object.keys(expected).length === 0;
  const a = actual as Record<string, unknown>;
  return Object.entries(expected).every(([key, value]) => same(value, a[key]));
}

/** Pass when the model called the expected tool with the expected fields, or one of the also_ok tools. */
export function grade(prompt: EvalPrompt, choice: Choice): Grade {
  if (!choice) return { pass: false, reason: "no tool called" };
  if (choice.name === prompt.expected_tool) {
    return argsMatch(prompt.expected_args, choice.input)
      ? { pass: true, reason: "expected tool and arguments" }
      : { pass: false, reason: `right tool, wrong arguments: ${JSON.stringify(choice.input).slice(0, 160)}` };
  }
  if (prompt.also_ok.includes(choice.name)) return { pass: true, reason: `acceptable tool ${choice.name}` };
  return { pass: false, reason: `chose ${choice.name} instead of ${prompt.expected_tool}` };
}

export type ResultRow = { id: string; prompt: string; expected: string; chosen: string; grade: Grade };

/** A Markdown results table, with the pass count on top. */
export function resultsTable(title: string, rows: ResultRow[]): string {
  const passed = rows.filter((r) => r.grade.pass).length;
  const cell = (s: string) => s.replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
  return [
    `## ${title}`,
    "",
    `Passed ${passed} of ${rows.length}.`,
    "",
    "| ID | Prompt | Expected | Chosen | Result |",
    "| --- | --- | --- | --- | --- |",
    ...rows.map((r) => `| ${r.id} | ${cell(r.prompt.slice(0, 80))} | ${cell(r.expected)} | ${cell(r.chosen)} | ${r.grade.pass ? "PASS" : "FAIL"}: ${cell(r.grade.reason)} |`),
    "",
  ].join("\n");
}

// ---------------------------------------------------------------------------
// Step 18: the RELEASE GATE's arithmetic (scripts/release-gate.ts runs it).
// Pure functions on the results files' text, so the tests can check them.

/** A pass count out of a total. */
export type PassRate = { passed: number; total: number };

/** The rate as a number from 0 to 1 (0 when nothing was graded). */
export function rate(r: PassRate): number {
  return r.total === 0 ? 0 : r.passed / r.total;
}

/**
 * The automated run (evals/results-automated.md, written by scripts/evals.ts):
 * adds up every "Passed X of Y." line, one per part.
 */
export function passRateFromAutomated(markdown: string): PassRate {
  let passed = 0;
  let total = 0;
  for (const m of markdown.matchAll(/^Passed (\d+) of (\d+)\.$/gm)) {
    passed += Number(m[1]);
    total += Number(m[2]);
  }
  return { passed, total };
}

/**
 * The manual pass (evals/results-manual.md): per client, the FINAL column of
 * every prompt row (| ID | Prompt | Expected tool | Widget | Claude first |
 * Claude final | ChatGPT first | ChatGPT final | Notes |). An empty cell
 * counts as not passed, so an unfinished pass cannot open the gate.
 */
export function passRateFromManual(markdown: string): { claude: PassRate; chatgpt: PassRate } {
  const claude = { passed: 0, total: 0 };
  const chatgpt = { passed: 0, total: 0 };
  for (const line of markdown.split(/\r?\n/)) {
    if (!/^\|\s*E\d+\s*\|/.test(line)) continue;
    const cells = line.split("|").map((c) => c.trim());
    // cells[0] is the empty text before the first "|".
    claude.total += 1;
    chatgpt.total += 1;
    if (cells[6] === "PASS") claude.passed += 1;
    if (cells[8] === "PASS") chatgpt.passed += 1;
  }
  return { claude, chatgpt };
}

/** The gate's verdict: open only when every rate is at least the minimum. */
export function gateVerdict(rates: Record<string, PassRate>, minRate: number): { open: boolean; lines: string[] } {
  const lines: string[] = [];
  let open = Object.keys(rates).length > 0;
  for (const [name, r] of Object.entries(rates)) {
    const ok = r.total > 0 && rate(r) >= minRate;
    if (!ok) open = false;
    lines.push(`${ok ? "OK  " : "LOW "} ${name}: ${r.passed}/${r.total} (${Math.round(rate(r) * 100)}%, minimum ${Math.round(minRate * 100)}%)`);
  }
  return { open, lines };
}
