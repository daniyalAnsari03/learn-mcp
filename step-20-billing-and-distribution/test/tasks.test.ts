// STEP 14: the MCP Tasks extension on top of the step 13 report Workflow.
//
// What these tests prove:
//   - the server declares io.modelcontextprotocol/tasks; a client that
//     declares it gets a task handle from generate_sales_report, and
//     tasks/get walks working -> completed with the saved report as result;
//   - a client WITHOUT the extension gets the plain result (the fallback),
//     and tasks/* refuse it with -32021;
//   - TENANT ISOLATION: another company's task id (and a colleague's) is
//     "Task not found" for tasks/get, tasks/update and tasks/cancel;
//   - cancelling a task terminates its Workflow run;
//   - a report over two years goes to input_required with an elicitation
//     form; tasks/update with yes continues, with no cancels;
//   - AUTHORITY AT RUN TIME: a user removed while the task waits in
//     input_required gets the task cancelled, not continued.
import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { newReportId, recordReport, type ReportParams } from "../src/reports";
import { TASKS_EXTENSION } from "../src/tasks";
import { envelopeOf } from "../src/tenant";
import { BASE, callTool, newUser, newUserWithSales, rpcRaw, tokenFor, withDb, type TestUser } from "./helpers";

/** The request _meta of a client that supports Tasks (or not). */
function metaFor(tasks: boolean) {
  return {
    "io.modelcontextprotocol/protocolVersion": "2026-07-28",
    "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
    "io.modelcontextprotocol/clientCapabilities": tasks ? { extensions: { [TASKS_EXTENSION]: {} } } : {},
  };
}

/** One JSON-RPC request to /mcp, like helpers.rpcRaw, with or without the Tasks capability. Mcp-Name is the tool name or the task id. */
async function rpc(method: string, params: Record<string, unknown>, u: TestUser, name: string, tasks = true) {
  const response = await exports.default.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers: {
      Host: new URL(BASE).host,
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": method,
      "Mcp-Name": name,
      Authorization: `Bearer ${u.token}`,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: metaFor(tasks) } }),
  });
  // The SDK answers some JSON-RPC errors with an HTTP error status (for example
  // -32021 "missing client capability" comes back as HTTP 400), always with a
  // JSON-RPC error body. Anything else that is not 200 is a real failure.
  const body = await response.text();
  if (response.status !== 200 && !(response.status === 400 && body.includes('"error"'))) {
    throw new Error(`${method} answered HTTP ${response.status}: ${body}`);
  }
  return JSON.parse(body) as { result?: any; error?: { code: number; message: string; data?: any } };
}

const startTask = (u: TestUser, args: Record<string, unknown>) => rpc("tools/call", { name: "generate_sales_report", arguments: args }, u, "generate_sales_report");
const getTask = (u: TestUser, taskId: string, tasks = true) => rpc("tasks/get", { taskId }, u, taskId, tasks);

/** Polls tasks/get until the task's status is one of `wanted`. */
async function waitForTask(u: TestUser, taskId: string, wanted: string[], seconds = 90) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const r = await getTask(u, taskId);
    if (r.result && wanted.includes(r.result.status)) return r.result;
    if (Date.now() > until) throw new Error(`task ${taskId} is ${JSON.stringify(r.result?.status ?? r.error)}, wanted ${wanted.join("/")}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** Waits until Cloudflare reports the run in one of `wanted` states. */
async function waitForRun(id: string, wanted: string[], seconds = 60) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const { status } = await (await env.SALES_REPORT.get(id)).status();
    if (wanted.includes(status)) return status;
    if (Date.now() > until) throw new Error(`run ${id} is ${status}, wanted ${wanted.join("/")}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

async function colleagueOf(u: TestUser, role: "admin" | "member", label: string): Promise<TestUser> {
  const other = await newUser(label);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), u.orgId, other.id, role, new Date().toISOString())
    .run();
  return { ...other, orgId: u.orgId, token: await tokenFor(other.id, u.orgId) };
}

describe("the Tasks extension: declared, opted into per request, with a fallback", () => {
  it("server/discover lists io.modelcontextprotocol/tasks", async () => {
    const u = await newUser("discover");
    const r = await rpcRaw("server/discover", {}, u.token);
    expect(r.body.result?.capabilities?.extensions?.[TASKS_EXTENSION]).toEqual({});
  });

  it("a Tasks client gets a task at once; tasks/get goes from working to completed with the report as result", async () => {
    const u = await newUserWithSales("task-happy");
    const r = await startTask(u, { year: 2026 });
    expect(r.result).toMatchObject({ resultType: "task", status: "working", ttlMs: null, pollIntervalMs: 3000 });
    const taskId = r.result.taskId as string;
    expect(taskId).toMatch(/^RPT-[0-9A-F]{12}$/);
    expect(Date.parse(r.result.createdAt)).not.toBeNaN();

    const done = await waitForTask(u, taskId, ["completed"]);
    expect(done.resultType).toBe("complete");
    expect(done.result.isError).toBeFalsy();
    expect(done.result.structuredContent).toMatchObject({ report_id: taskId, status: "awaiting_approval", year: 2026 });
    expect(done.result.structuredContent.summary.orders).toBeGreaterThan(0);
    // The step 13 tools still work on the same report.
    const status = await callTool(u, "get_report_status", { report_id: taskId });
    expect(status.result!.structuredContent).toMatchObject({ status: "awaiting_approval" });
  }, 180_000);

  it("a client without Tasks gets the plain result, and tasks/* refuse it with -32021", async () => {
    const u = await newUserWithSales("task-fallback");
    // Step 20: on Free a one-year report is a large share of the month (50 of 300 units) and asks a person first;
    // that is tested in billing.test.ts. This test is about the Tasks fallback, so the company is on Pro (50 of 3,000).
    await withDb((db) => db.query("INSERT INTO company_plans (org_id, plan) VALUES ($1, 'pro')", [u.orgId]));
    const r = await rpc("tools/call", { name: "generate_sales_report", arguments: { year: 2026 } }, u, "generate_sales_report", false);
    expect(r.result.resultType).not.toBe("task");
    expect(r.result.structuredContent).toMatchObject({ status: "running", year: 2026 });
    const g = await getTask(u, r.result.structuredContent.report_id, false);
    expect(g.error?.code).toBe(-32021);
    expect(g.error?.data?.requiredCapabilities).toEqual({ extensions: { [TASKS_EXTENSION]: {} } });
  });

  it("the plain fallback for a two-year report: refused until the user confirms (step 16: a sealed token, not confirm_large), then runs without asking", async () => {
    const u = await newUserWithSales("two-call");
    const first = await callTool(u, "start_sales_report", { year: 2026, years: 2 }, { confirm: false });
    expect(first.result!.isError).toBe(true);
    expect(first.result!.content![0]!.text).toMatch(/confirmation_token/);
    // Step 14's confirm_large no longer exists (the schema drops it): the model
    // could set it by itself, so it still gets the confirmation request.
    const flag = await callTool(u, "start_sales_report", { year: 2026, years: 2, confirm_large: true }, { confirm: false });
    expect(flag.result!.isError).toBe(true);
    expect(flag.result!.content![0]!.text).toMatch(/confirmation_token/);
    // callTool plays the person who types REPORT.
    const second = await callTool(u, "start_sales_report", { year: 2026, years: 2 });
    const id = second.result!.structuredContent.report_id as string;
    const done = await waitForTask(u, id, ["completed"]);
    expect(done.result.structuredContent).toMatchObject({ status: "awaiting_approval", first_year: 2025, year: 2026 });
  }, 180_000);
});

describe("tenant isolation: a task id from another company is refused", () => {
  it("tasks/get, tasks/update and tasks/cancel all say 'Task not found' to another company and to a colleague", async () => {
    const a = await newUserWithSales("task-a");
    const b = await newUserWithSales("task-b");
    const started = await startTask(a, { year: 2026, years: 2 }); // it will wait in input_required
    const taskId = started.result.taskId as string;
    await waitForTask(a, taskId, ["input_required"]);
    const colleague = await colleagueOf(a, "admin", "task-colleague");
    for (const other of [b, colleague]) {
      for (const [method, params] of [
        ["tasks/get", { taskId }],
        ["tasks/update", { taskId, inputResponses: { [`confirm-${taskId}`]: { action: "accept", content: { confirm: true } } } }],
        ["tasks/cancel", { taskId }],
      ] as const) {
        const r = await rpc(method, params, other, taskId);
        expect(r.error, method).toMatchObject({ code: -32602, message: "Failed to retrieve task: Task not found" });
      }
    }
    // A's task is untouched: still waiting for A's answer, and its run is still alive.
    expect((await getTask(a, taskId)).result.status).toBe("input_required");
    expect(await waitForRun(taskId, ["waiting", "running"])).toMatch(/waiting|running/);
  }, 180_000);
});

describe("input_required: confirming a report over two years", () => {
  it("asks with an elicitation form; yes through tasks/update continues to the report", async () => {
    const u = await newUserWithSales("confirm-yes");
    const taskId = (await startTask(u, { year: 2026, years: 2 })).result.taskId as string;
    const asking = await waitForTask(u, taskId, ["input_required"]);
    const key = `confirm-${taskId}`;
    expect(Object.keys(asking.inputRequests)).toEqual([key]);
    expect(asking.inputRequests[key]).toMatchObject({ method: "elicitation/create", params: { mode: "form", requestedSchema: { required: ["confirm"] } } });
    expect(asking.inputRequests[key].params.message).toMatch(/2025 to 2026.*order lines/);

    // An answer to a key that is not open is ignored.
    await rpc("tasks/update", { taskId, inputResponses: { "something-else": { action: "accept", content: { confirm: true } } } }, u, taskId);
    expect((await getTask(u, taskId)).result.status).toBe("input_required");

    const ack = await rpc("tasks/update", { taskId, inputResponses: { [key]: { action: "accept", content: { confirm: true } } } }, u, taskId);
    expect(ack.result).toMatchObject({ resultType: "complete" });
    const done = await waitForTask(u, taskId, ["completed"]);
    expect(done.result.structuredContent.summary.months.map((m: { month: string }) => m.month)).toContain("2025-12");
  }, 180_000);

  it("no through tasks/update cancels the report", async () => {
    const u = await newUserWithSales("confirm-no");
    const taskId = (await startTask(u, { year: 2026, years: 2 })).result.taskId as string;
    await waitForTask(u, taskId, ["input_required"]);
    await rpc("tasks/update", { taskId, inputResponses: { [`confirm-${taskId}`]: { action: "decline" } } }, u, taskId);
    const done = await waitForTask(u, taskId, ["cancelled"]);
    expect(done.statusMessage).toMatch(/chose not to run/);
  }, 180_000);
});

describe("cancellation and authority at run time", () => {
  it("tasks/cancel cancels the report and terminates its Workflow run", async () => {
    const u = await newUserWithSales("cancel-me");
    const taskId = (await startTask(u, { year: 2026, years: 2 })).result.taskId as string;
    await waitForTask(u, taskId, ["input_required"]);
    const ack = await rpc("tasks/cancel", { taskId }, u, taskId);
    expect(ack.result).toMatchObject({ resultType: "complete" });
    expect((await getTask(u, taskId)).result).toMatchObject({ status: "cancelled", statusMessage: "You cancelled this report." });
    expect(await waitForRun(taskId, ["terminated"])).toBe("terminated");
  }, 180_000);

  it("the user is removed while the task waits in input_required: the task is cancelled, not continued", async () => {
    const boss = await newUserWithSales("removed-boss");
    const member = await colleagueOf(boss, "member", "removed-member");
    // The member's two-year report, waiting for their answer.
    const envelope = envelopeOf({ orgId: boss.orgId, userId: member.id, requestId: crypto.randomUUID().replace(/-/g, "") });
    const id = newReportId();
    await forTenant({ orgId: boss.orgId, tier: "shared", databaseBinding: null }, (db) => recordReport(db, envelope, id, 2026, 2025));
    const params: ReportParams = { kind: "sales-report", v: 1, envelope, report_id: id, year: 2026, first_year: 2025, confirmed: false };
    await env.SALES_REPORT.create({ id, params });
    await waitForTask(member, id, ["input_required"]);

    // Removed from the company. Their answer (sent just before) still reaches the run.
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(member.id, boss.orgId).run();
    await (await env.SALES_REPORT.get(id)).sendEvent({ type: "report-confirmation", payload: { confirmed: true, by: member.id, request_id: "answer1" } });
    await waitForRun(id, ["complete"]);
    const row = (await withDb(async (db) => (await db.query("SELECT status, stop_reason, summary FROM sales_reports WHERE org_id = $1 AND report_id = $2", [boss.orgId, id])).rows))[0];
    expect(row).toMatchObject({ status: "cancelled", summary: null });
    expect(row.stop_reason).toMatch(/removed from the company while it waited/);
    // And the removed user can no longer reach the server at all.
    const gone = await rpcRaw("tools/list", {}, member.token);
    expect(gone.status).toBe(403);
  }, 180_000);

  it("an answer from someone else than the requester cancels the report", async () => {
    const u = await newUserWithSales("wrong-answerer");
    const taskId = (await startTask(u, { year: 2026, years: 2 })).result.taskId as string;
    await waitForTask(u, taskId, ["input_required"]);
    await (await env.SALES_REPORT.get(taskId)).sendEvent({ type: "report-confirmation", payload: { confirmed: true, by: "someone-else", request_id: "x" } });
    const done = await waitForTask(u, taskId, ["cancelled"]);
    expect(done.statusMessage).toMatch(/did not come from the person/);
  }, 180_000);
});
