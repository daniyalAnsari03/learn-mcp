// STEP 13: durable year-end sales reports with Cloudflare Workflows.
//
// What these tests prove:
//   - the tools: start_sales_report answers at once with a report id, the
//     real Workflow (run locally by the test runtime) reads the year in pages,
//     computes the same totals as a direct SQL query, saves them and waits;
//     approve_report sends the approval and the run publishes;
//   - TENANT ISOLATION: every run carries the tenant envelope; another
//     company's status and approve calls get "not found"; a forged run
//     (company B's envelope with company A's report id) writes nothing;
//   - AUTHORITY AT RUN TIME: an approver demoted between approval and
//     publish, or a requester removed while the report waits, stops the
//     report as refused, never published;
//   - durability: a step that fails is retried and the run still finishes;
//     a step that keeps failing marks the report failed; no approval in time
//     expires it.
import { env } from "cloudflare:workers";
import { introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { computeTotals, newReportId, recordReport, type ReportParams } from "../src/reports";
import { envelopeOf } from "../src/tenant";
import { callTool, newUser, newUserWithSales, tokenFor, withDb, type TestUser } from "./helpers";

const tool = async (u: TestUser, name: string, args: Record<string, unknown> = {}) => (await callTool(u, name, args)).result!;
const routeOf = (u: TestUser) => ({ orgId: u.orgId, tier: "shared" as const, databaseBinding: null });
const envelopeFor = (u: TestUser) => envelopeOf({ orgId: u.orgId, userId: u.id, requestId: crypto.randomUUID().replace(/-/g, "") });

/** The row as the owner sees it (BYPASSRLS), to check what the run wrote. */
const reportRow = (orgId: string, id: string) =>
  withDb(
    async (db) =>
      (await db.query("SELECT org_id, status, stage, summary, approved_by, stop_reason FROM sales_reports WHERE report_id = $1", [id])).rows as {
        org_id: string;
        status: string;
        stage: string;
        summary: any;
        approved_by: string | null;
        stop_reason: string | null;
      }[],
  ).then((rows) => rows.filter((r) => r.org_id === orgId));

/** Polls the row until its status is one of `wanted` (the run is in the background). */
async function waitForReport(orgId: string, id: string, wanted: string[], seconds = 60): Promise<Awaited<ReturnType<typeof reportRow>>[number]> {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const [row] = await reportRow(orgId, id);
    if (row && wanted.includes(row.status)) return row;
    if (Date.now() > until) throw new Error(`report ${id} is ${row?.status ?? "missing"}, wanted ${wanted.join("/")}`);
    await new Promise((r) => setTimeout(r, 500));
  }
}

/** Records a report exactly as the tool does, and returns the params its run gets (without starting it). */
async function prepareReport(u: TestUser, year = 2026): Promise<ReportParams> {
  const envelope = envelopeFor(u);
  const id = newReportId();
  await forTenant(routeOf(u), (db) => recordReport(db, envelope, id, year));
  return { kind: "sales-report", v: 1, envelope, report_id: id, year };
}

/** A second person in `u`'s company with the given role. */
async function colleagueOf(u: TestUser, role: "admin" | "member", label: string): Promise<TestUser> {
  const other = await newUser(label);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), u.orgId, other.id, role, new Date().toISOString())
    .run();
  return { ...other, orgId: u.orgId, token: await tokenFor(other.id, u.orgId) };
}

/** The year's totals straight from SQL, to check the Workflow's arithmetic against. */
const truth = (orgId: string, year: number) =>
  withDb(async (db) => {
    const r = (
      await db.query(
        `SELECT count(DISTINCT o.order_id)::int AS orders, count(*)::int AS lines, sum(i.quantity)::int AS units, round(sum(i.quantity * i.unit_price), 2)::float8 AS revenue
         FROM orders o JOIN order_items i ON i.org_id = o.org_id AND i.order_id = o.order_id
         WHERE o.org_id = $1 AND extract(year FROM o.order_date) = $2`,
        [orgId, year],
      )
    ).rows[0];
    return r as { orders: number; lines: number; units: number; revenue: number };
  });

describe("computing the totals (plain TypeScript)", () => {
  it("totals by month, product and customer; ties broken by id; money rounded at the end", () => {
    const t = computeTotals(2026, [
      [
        { o: "A", m: 202601, c: 2, p: 5, q: 2, a: 10.105 },
        { o: "A", m: 202601, c: 2, p: 6, q: 1, a: 5 },
      ],
      [{ o: "B", m: 202603, c: 1, p: 6, q: 4, a: 20 }],
    ]);
    expect(t).toMatchObject({ year: 2026, orders: 2, lines: 3, units: 7, revenue: 35.11, products_sold: 2, customers_buying: 2 });
    expect(t.months).toEqual([
      { month: "2026-01", orders: 1, revenue: 15.11 },
      { month: "2026-03", orders: 1, revenue: 20 },
    ]);
    expect(t.top_products).toEqual([
      { product_id: 6, units: 5, revenue: 25 },
      { product_id: 5, units: 2, revenue: 10.11 },
    ]);
    // Customers 1 and 2 both bought 20 and 15.105: highest revenue first.
    expect(t.top_customers.map((c) => c.customer_id)).toEqual([1, 2]);
    // The same pages always give the same answer (a retried step is safe).
    expect(computeTotals(2026, [[{ o: "X", m: 202602, c: 9, p: 1, q: 1, a: 1 }]])).toEqual(computeTotals(2026, [[{ o: "X", m: 202602, c: 9, p: 1, q: 1, a: 1 }]]));
  });
});

describe("start, check, approve: end to end through /mcp and the real local Workflow", () => {
  it("starts at once, reads the year in pages, matches SQL, waits for approval, then publishes", async () => {
    // No introspector here: the run goes exactly as in production, and the
    // test watches the report row and the tools, like the model would.
    const u = await newUserWithSales("report-boss");

    const started = await tool(u, "start_sales_report", { year: 2026 });
    expect(started.isError).toBeFalsy();
    const id = started.structuredContent.report_id as string;
    expect(id).toMatch(/^RPT-[0-9A-F]{12}$/);
    expect(started.structuredContent).toMatchObject({ status: "running", year: 2026 });

    const waiting = await waitForReport(u.orgId, id, ["awaiting_approval"]);
    const sql = await truth(u.orgId, 2026);
    expect(waiting.summary).toMatchObject({ orders: sql.orders, lines: sql.lines, units: sql.units, revenue: sql.revenue });
    expect(waiting.summary.top_products[0].name).toEqual(expect.any(String));
    // The demo year has more than 100 lines, so the run read more than one page.
    expect(sql.lines).toBeGreaterThan(100);

    const status = await tool(u, "get_report_status", { report_id: id });
    expect(status.structuredContent).toMatchObject({ report_id: id, status: "awaiting_approval", finished: false, requested_by_you: true, stage: "waiting for approval" });
    expect(status.content![0]!.text).toMatch(/approve_report/);

    const approved = await tool(u, "approve_report", { report_id: id });
    expect(approved.structuredContent).toEqual({ report_id: id, status: "approval_sent" });
    await waitForReport(u.orgId, id, ["published"]);

    const done = await tool(u, "get_report_status", {}); // no id: my latest report
    expect(done.structuredContent).toMatchObject({ report_id: id, status: "published", finished: true });
    expect((await reportRow(u.orgId, id))[0]!.approved_by).toBe(u.id);
    // A second approval changes nothing.
    expect((await tool(u, "approve_report", { report_id: id })).content![0]!.text).toMatch(/already published/);
  }, 180_000);

  it("refuses a future year and approval of a report that is still running", async () => {
    const u = await newUserWithSales("report-early");
    const r = await tool(u, "start_sales_report", { year: new Date().getUTCFullYear() + 1 });
    expect(r.isError).toBe(true);
    expect(r.content![0]!.text).toMatch(/in the future/);

    const params = await prepareReport(u); // recorded, but its run never started
    const early = await tool(u, "approve_report", { report_id: params.report_id });
    expect(early.isError).toBe(true);
    expect(early.content![0]!.text).toMatch(/still being computed/);
  });

  it("members can start and check their own reports but not approve; they cannot see a colleague's", async () => {
    const boss = await newUserWithSales("report-owner");
    const member = await colleagueOf(boss, "member", "report-member");
    const bossReport = await prepareReport(boss);
    const r = await tool(member, "approve_report", { report_id: bossReport.report_id });
    expect(r.isError).toBe(true);
    expect(r.content![0]!.text).toMatch(/only company admins/);
    const peek = await tool(member, "get_report_status", { report_id: bossReport.report_id });
    expect(peek.isError).toBe(true);
    expect(peek.content![0]!.text).toMatch(/was not found/);
    // The admin CAN see a member's report (to approve it).
    const memberReport = await prepareReport(member);
    const seen = await tool(boss, "get_report_status", { report_id: memberReport.report_id });
    expect(seen.structuredContent).toMatchObject({ report_id: memberReport.report_id, requested_by_you: false });
  });
});

describe("tenant isolation", () => {
  it("another company's admin gets 'not found' for status and approval, even with ids in the input", async () => {
    const a = await newUserWithSales("iso-a");
    const b = await newUserWithSales("iso-b");
    const params = await prepareReport(a);
    for (const name of ["get_report_status", "approve_report"]) {
      // Step 16: with a company or user in the input the call is refused outright.
      const forged = await tool(b, name, { report_id: params.report_id, org_id: a.orgId, user_id: a.id });
      expect(forged.isError, name).toBe(true);
      expect(forged.content![0]!.text).toMatch(/no tool accepts a company or user/);
      const r = await tool(b, name, { report_id: params.report_id });
      expect(r.isError, name).toBe(true);
      expect(r.content![0]!.text).toBe(`Report ${params.report_id} was not found among your company's reports. Check the id that start_sales_report returned.`);
    }
    expect((await reportRow(a.orgId, params.report_id))[0]!.status).toBe("running");
  });

  it("a forged run (company B's envelope with company A's report id) reads and writes nothing", async () => {
    const a = await newUserWithSales("forge-a");
    const b = await newUserWithSales("forge-b");
    const params = await prepareReport(a);
    const forged: ReportParams = { ...params, envelope: envelopeFor(b) };
    const forgedId = newReportId(); // a different run id, same report id inside
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, forgedId);
    await env.SALES_REPORT.create({ id: forgedId, params: forged });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toMatchObject({ outcome: "ignored", reason: "unknown_report" });
    // A's report is untouched; B has no report at all.
    expect((await reportRow(a.orgId, params.report_id))[0]).toMatchObject({ status: "running", stage: "starting", summary: null });
    expect(await reportRow(b.orgId, params.report_id)).toEqual([]);
  });
});

describe("authority at run time", () => {
  it("the approver is demoted between approval and publish: the report is refused, not published", async () => {
    const u = await newUserWithSales("demoted-approver");
    const params = await prepareReport(u);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.report_id);
    await env.SALES_REPORT.create({ id: params.report_id, params });
    await waitForReport(u.orgId, params.report_id, ["awaiting_approval"]);

    // approve_report accepted the approval while u was an admin; the demotion
    // lands before the publish step runs. Here: demote, then deliver the very
    // event approve_report sends.
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(u.id, u.orgId).run();
    await (await env.SALES_REPORT.get(params.report_id)).sendEvent({ type: "report-approval", payload: { approved_by: u.id, request_id: "approval1" } });
    await instance.waitForStatus("complete");

    const row = await waitForReport(u.orgId, params.report_id, ["refused"]);
    expect(row.stop_reason).toMatch(/no longer a company admin/);
    expect(row.approved_by).toBeNull();
    const s = await tool({ ...u, token: await tokenFor(u.id, u.orgId) }, "get_report_status", { report_id: params.report_id });
    expect(s.structuredContent).toMatchObject({ status: "refused", finished: true });
  }, 120_000);

  it("the requester is removed while the report waits: an admin's approval does not publish it", async () => {
    const boss = await newUserWithSales("waiting-boss");
    const member = await colleagueOf(boss, "member", "waiting-member");
    const params = await prepareReport(member);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.report_id);
    await env.SALES_REPORT.create({ id: params.report_id, params });
    await waitForReport(boss.orgId, params.report_id, ["awaiting_approval"]);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(member.id, boss.orgId).run();
    const approved = await tool(boss, "approve_report", { report_id: params.report_id });
    expect(approved.structuredContent).toMatchObject({ status: "approval_sent" });
    await instance.waitForStatus("complete");
    const row = await waitForReport(boss.orgId, params.report_id, ["refused"]);
    expect(row.stop_reason).toMatch(/asked for this report is no longer a member/);
  }, 120_000);

  it("a requester removed before the run starts gets no report at all", async () => {
    const u = await newUserWithSales("removed-before");
    const params = await prepareReport(u);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(u.id, u.orgId).run();
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.report_id);
    await env.SALES_REPORT.create({ id: params.report_id, params });
    await instance.waitForStatus("complete");
    const row = await waitForReport(u.orgId, params.report_id, ["refused"]);
    expect(row.summary).toBeNull();
  });
});

describe("durability: retries, failure and expiry", () => {
  it("a step that fails twice is retried and the run still finishes", async () => {
    const u = await newUserWithSales("flaky-report");
    const params = await prepareReport(u);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.report_id);
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read orders page 2" }, new Error("Neon is waking up"), 2);
    });
    await env.SALES_REPORT.create({ id: params.report_id, params });
    const row = await waitForReport(u.orgId, params.report_id, ["awaiting_approval"]);
    expect(row.summary.lines).toBe((await truth(u.orgId, 2026)).lines);
  }, 120_000);

  it("a step that keeps failing marks the report failed, and the status tool explains it", async () => {
    const u = await newUserWithSales("broken-report");
    const params = await prepareReport(u);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.report_id);
    await instance.modify(async (m) => {
      await m.disableRetryDelays();
      await m.mockStepError({ name: "read orders page 1" }, new Error("database down"));
    });
    await env.SALES_REPORT.create({ id: params.report_id, params });
    await instance.waitForStatus("errored");
    const row = await waitForReport(u.orgId, params.report_id, ["failed"]);
    expect(row.stop_reason).toMatch(/kept failing/);
    const s = await tool(u, "get_report_status", { report_id: params.report_id });
    expect(s.structuredContent).toMatchObject({ status: "failed", finished: true, run_status: "errored" });
  }, 120_000);

  it("nobody approves in time: the report expires", async () => {
    const u = await newUserWithSales("expired-report");
    const params = await prepareReport(u);
    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, params.report_id);
    await instance.modify(async (m) => {
      await m.forceEventTimeout({ name: "wait for approval" });
    });
    await env.SALES_REPORT.create({ id: params.report_id, params });
    await instance.waitForStatus("complete");
    expect(await instance.getOutput()).toEqual({ report_id: params.report_id, outcome: "expired" });
    expect((await waitForReport(u.orgId, params.report_id, ["expired"])).stop_reason).toMatch(/Nobody approved/);
  }, 120_000);
});
