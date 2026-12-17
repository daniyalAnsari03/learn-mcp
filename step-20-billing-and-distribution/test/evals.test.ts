// Step 17: keeps the eval set honest on every test run. The evals themselves
// need a real model (npm run evals, or the manual pass), but whether the eval
// FILE still matches the server does not: a renamed tool, a removed widget or
// a changed input schema fails here, in CI, before anyone runs an eval.
import { describe, expect, it } from "vitest";
import prompts from "../evals/prompts.json";
import { argsMatch, gateVerdict, grade, passRateFromAutomated, passRateFromManual, resultsTable, type EvalFile } from "../scripts/eval-lib";
import { newUser, rpcRaw } from "./helpers";

const file = prompts as EvalFile;

type JsonSchema = { type?: string | string[]; enum?: unknown[]; properties?: Record<string, JsonSchema>; items?: JsonSchema; anyOf?: JsonSchema[] };
type ListedTool = { name: string; inputSchema: JsonSchema; _meta?: { ui?: { resourceUri?: string } } };

/** A small JSON Schema check, enough for our flat inputs: known field, right type, allowed enum value. */
function fits(schema: JsonSchema | undefined, value: unknown, where: string): string[] {
  if (!schema) return [`${where}: not a field of the tool`];
  if (schema.anyOf) return schema.anyOf.some((s) => fits(s, value, where).length === 0) ? [] : [`${where}: matches none of the allowed shapes`];
  if (schema.enum && !schema.enum.includes(value)) return [`${where}: ${JSON.stringify(value)} is not one of ${JSON.stringify(schema.enum)}`];
  const types = schema.type === undefined ? [] : Array.isArray(schema.type) ? schema.type : [schema.type];
  const actual = Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  if (types.length && !types.includes(actual) && !(actual === "integer" && types.includes("number"))) return [`${where}: expected ${types.join("|")}, got ${actual}`];
  if (actual === "array" && schema.items) return (value as unknown[]).flatMap((v, i) => fits(schema.items, v, `${where}[${i}]`));
  if (actual === "object" && schema.properties) {
    return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) => fits(schema.properties![k], v, `${where}.${k}`));
  }
  return [];
}

describe("the eval set matches the server", () => {
  it("has 30 prompts with unique ids, from a manager and staff", () => {
    expect(file.prompts).toHaveLength(30);
    expect(new Set(file.prompts.map((p) => p.id)).size).toBe(30);
    expect(new Set(file.prompts.map((p) => p.who))).toEqual(new Set(["manager", "staff"]));
  });

  it("every expected tool, acceptable tool and widget exists in the real tools/list, and every expected argument fits the tool's schema", async () => {
    const u = await newUser("evals");
    const r = await rpcRaw("tools/list", {}, u.token);
    expect(r.status).toBe(200);
    const tools = new Map((r.body.result!.tools as ListedTool[]).map((t) => [t.name, t]));
    const problems: string[] = [];
    for (const p of file.prompts) {
      const tool = tools.get(p.expected_tool);
      if (!tool) {
        problems.push(`${p.id}: no tool ${p.expected_tool}`);
        continue;
      }
      for (const alt of p.also_ok) if (!tools.has(alt)) problems.push(`${p.id}: no tool ${alt}`);
      if ((tool._meta?.ui?.resourceUri ?? null) !== p.widget) problems.push(`${p.id}: ${p.expected_tool} shows ${tool._meta?.ui?.resourceUri ?? "no widget"}, not ${p.widget}`);
      for (const [key, value] of Object.entries(p.expected_args)) problems.push(...fits(tool.inputSchema.properties?.[key], value, `${p.id} ${p.expected_tool}.${key}`));
    }
    expect(problems).toEqual([]);
  });

  it("read_only prompts only expect read-only tools (the live run never writes)", async () => {
    const u = await newUser("evals-ro");
    const r = await rpcRaw("tools/list", {}, u.token);
    const tools = r.body.result!.tools as { name: string; annotations?: { readOnlyHint?: boolean } }[];
    const readOnly = new Set(tools.filter((t) => t.annotations?.readOnlyHint === true).map((t) => t.name));
    for (const p of file.prompts.filter((x) => x.read_only)) {
      expect(readOnly.has(p.expected_tool), `${p.id} ${p.expected_tool}`).toBe(true);
    }
  });
});

describe("grading (scripts/eval-lib.ts)", () => {
  const p = file.prompts.find((x) => x.id === "E04")!; // list_orders from 2026-11-01 to 2026-11-30

  it("passes the expected tool with the expected fields, extra fields allowed", () => {
    expect(grade(p, { name: "list_orders", input: { from: "2026-11-01", to: "2026-11-30", page_size: 20 } })).toMatchObject({ pass: true });
  });

  it("fails the right tool with wrong arguments, a wrong tool, and no tool", () => {
    expect(grade(p, { name: "list_orders", input: { from: "2026-10-01", to: "2026-10-31" } }).pass).toBe(false);
    expect(grade(p, { name: "get_sales_summary", input: { group_by: "month" } })).toMatchObject({ pass: false, reason: "chose get_sales_summary instead of list_orders" });
    expect(grade(p, null)).toMatchObject({ pass: false, reason: "no tool called" });
  });

  it("accepts a tool listed in also_ok", () => {
    const e08 = file.prompts.find((x) => x.id === "E08")!;
    expect(grade(e08, { name: "get_sales_summary", input: { group_by: "product" } }).pass).toBe(true);
  });

  it("compares text without case or surrounding spaces, and arrays element by element", () => {
    expect(argsMatch({ customer: "Clifton Mart" }, { customer: " clifton mart " })).toBe(true);
    expect(argsMatch({ items: [{ product_id: 5, quantity: 2 }] }, { items: [{ product_id: 5, quantity: 2 }] })).toBe(true);
    expect(argsMatch({ items: [{ product_id: 5, quantity: 2 }] }, { items: [{ product_id: 5, quantity: 3 }] })).toBe(false);
    expect(argsMatch({}, undefined)).toBe(true);
  });

  it("writes a Markdown table with the pass count, escaping | in prompts", () => {
    const table = resultsTable("t", [{ id: "E1", prompt: "a | b", expected: "x", chosen: "x", grade: { pass: true, reason: "ok" } }]);
    expect(table).toContain("Passed 1 of 1.");
    expect(table).toContain("a \\| b");
  });
});

// Step 18: the release gate's arithmetic (scripts/release-gate.ts).
describe("release gate", () => {
  const row = (id: string, claudeFinal: string, chatgptFinal: string) =>
    `| ${id} | a prompt | some_tool | - | PASS | ${claudeFinal} | PASS | ${chatgptFinal} | notes |`;

  it("reads the FINAL column per client from the manual pass, and an empty cell is not a pass", () => {
    const md = ["| ID | Prompt | Expected tool | Widget | Claude first | Claude final | ChatGPT first | ChatGPT final | Notes |", "| --- |", row("E01", "PASS", "PASS"), row("E02", "FAIL", "PASS"), row("E03", "", "PASS")].join("\n");
    expect(passRateFromManual(md)).toEqual({ claude: { passed: 1, total: 3 }, chatgpt: { passed: 3, total: 3 } });
  });

  it("adds up every 'Passed X of Y.' line of the automated results", () => {
    expect(passRateFromAutomated("## Part 1\n\nPassed 27 of 30.\n\n## Part 2\n\nPassed 7 of 8.\n")).toEqual({ passed: 34, total: 38 });
  });

  it("opens only when every rate reaches the minimum, and never on nothing", () => {
    expect(gateVerdict({ a: { passed: 30, total: 30 }, b: { passed: 30, total: 30 } }, 1).open).toBe(true);
    expect(gateVerdict({ a: { passed: 30, total: 30 }, b: { passed: 29, total: 30 } }, 1).open).toBe(false);
    expect(gateVerdict({ a: { passed: 0, total: 0 } }, 0).open).toBe(false);
    expect(gateVerdict({}, 0).open).toBe(false);
  });

  it("the historical regression fixture passes, while Step 19 has its own client evidence", async () => {
    const gate = (await import("../evals/gate.json")).default;
    expect(gate.manual.file).toBe("evals/dashboard-results.md");
    const dashboard = (await import("../evals/dashboard-results.md?raw")).default;
    const current = passRateFromManual(dashboard);
    expect(current.claude.total).toBe(20);
    expect(current.chatgpt.total).toBe(20);
    const manual = (await import("../evals/results-manual.md?raw")).default;
    const r = passRateFromManual(manual);
    expect(gateVerdict({ claude: r.claude, chatgpt: r.chatgpt }, gate.manual.min_pass_rate).open).toBe(true);
  });
});
