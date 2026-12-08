// Step 17: structured logs. Unit tests of the log record (allow-list,
// redaction, error types), and an integration test that a real tool call over
// MCP writes ONE JSON line with the right fields and none of the arguments.
import { afterEach, describe, expect, it, vi } from "vitest";
import { errorType, logRecord, withSpan, type LogFields } from "../src/observability";
import { callTool, newUserWithSales } from "./helpers";

afterEach(() => vi.restoreAllMocks());

/** Every JSON line written to console.log / warn / error while `work` runs. */
async function captureLogs(work: () => Promise<unknown>): Promise<Record<string, unknown>[]> {
  const lines: unknown[] = [];
  for (const level of ["log", "warn", "error"] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void lines.push(args[0]));
  await work();
  vi.restoreAllMocks();
  return lines.flatMap((l) => {
    if (typeof l !== "string" || !l.startsWith("{")) return [];
    try {
      return [JSON.parse(l) as Record<string, unknown>];
    } catch {
      return [];
    }
  });
}

describe("logRecord (unit)", () => {
  it("keeps only allowed fields, in a flat JSON object with a level", () => {
    const sneaky = { event: "tool_call", tool: "create_order", arguments: { email: "a@b.co" }, password: "x" } as unknown as LogFields;
    expect(logRecord(sneaky)).toEqual({ level: "info", event: "tool_call", tool: "create_order" });
  });

  it("replaces anything that looks like an email and cuts long values", () => {
    const r = logRecord({ event: "x", user_id: "ayesha@traders.example.com", request_id: "r".repeat(500) });
    expect(r.user_id).toBe("[redacted]");
    expect(String(r.request_id)).toHaveLength(80);
  });

  it("errorType gives a Postgres code or a class name, never the message", () => {
    expect(errorType(Object.assign(new Error("duplicate key value (secret row)"), { code: "23505" }))).toBe("pg_23505");
    expect(errorType(new TypeError("Ayesha Traders has no city"))).toBe("TypeError");
    expect(errorType("boom")).toBe("string");
  });

  it("withSpan returns the result and rethrows the same error", async () => {
    expect(await withSpan("t", { a: 1 }, async () => 42)).toBe(42);
    const e = new RangeError("x");
    await expect(withSpan("t", {}, async () => Promise.reject(e))).rejects.toBe(e);
  });
});

describe("structured logs of a real tool call (integration over MCP)", () => {
  it("one tool_call line with ids, tool, outcome and duration, plus db_transaction lines, and no argument values", async () => {
    const u = await newUserWithSales("logs");
    const lines = await captureLogs(() => callTool(u, "list_orders", { customer: "Ayesha Traders" }));
    const calls = lines.filter((l) => l.event === "tool_call");
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ level: "info", tool: "list_orders", outcome: "ok", org_id: u.orgId, user_id: u.id });
    expect(typeof calls[0]!.duration_ms).toBe("number");
    expect(typeof calls[0]!.request_id).toBe("string");
    expect(lines.some((l) => l.event === "db_transaction" && l.db_binding === "HYPERDRIVE" && l.read_only === true && l.outcome === "ok")).toBe(true);
    // The argument value never reaches the logs.
    expect(JSON.stringify(lines)).not.toContain("Ayesha");
    // A healthy call writes NO error-level line. (Before this test, closing
    // each connection logged a "db_connection_error" at error level on every
    // request, which made the dashboard show hundreds of false errors.)
    expect(lines.filter((l) => l.level === "error")).toEqual([]);
  });

  it("a refused call is logged as refused, and an invalid one as an error with a type, never a message", async () => {
    const u = await newUserWithSales("logs-err");
    const refused = await captureLogs(() => callTool(u, "list_orders", { org_id: "someone-else" }));
    expect(refused.find((l) => l.event === "tool_call")).toMatchObject({ tool: "list_orders", outcome: "refused" });
    const invalid = await captureLogs(() => callTool(u, "list_orders", { from: "2026-12-01", to: "2026-01-01" }));
    const line = invalid.find((l) => l.event === "tool_call")!;
    expect(line.outcome).toBe("error");
    expect(typeof line.error_type).toBe("string");
    expect(JSON.stringify(invalid)).not.toContain("2026-12-01");
  });
});
