// Step 13: year-end sales reports. Plain TypeScript, like orders.ts and
// imports.ts: no Cloudflare bindings here. The Workflow (report-workflow.ts)
// and the tools (server.ts) are the edges; they pass in a database and a
// membership store.
//
// The flow:
//   1. start_sales_report: recordReport() writes ONE sales_reports row for the
//      caller's company (status running) and the tool starts a Workflow run
//      whose instance id is the same report_id, with the tenant envelope
//      (orgId, userId, requestId from the verified token) as its params.
//   2. The Workflow, step by step:
//        check the report     -> checkReport()     the row is this company's and this user's
//        read orders page N   -> readOrdersPage()  one page of the year's order lines
//        compute totals       -> computeTotals()   pure: by month, product, customer
//        save report          -> saveReport()      summary saved, status awaiting_approval
//        wait for approval    -> step.waitForEvent (approve_report sends it)
//        publish report       -> publishReport()   after re-checking both people's rights
//   3. get_report_status reads the row (and the run's status from Cloudflare).
//
// The company ONLY ever comes from the envelope (and, before that, from the
// verified token). No tool takes a company or a user id.

import { z } from "zod";
import { confirmationFields } from "./confirm";
import type { Queryable } from "./db";
import { OrderInputError } from "./orders";
import { assertSafeId, isAdmin, tenantEnvelopeSchema, type MembershipStore, type TenantEnvelope } from "./tenant";

// ---------------------------------------------------------------- limits and names

/** Order lines per page. Small on purpose: the demo year (about 200 lines) takes 3 pages, so the paging is visible. */
export const PAGE_LINES = 100;
/** At most this many pages (20,000 lines) in one report; more is refused with a clear reason. */
export const MAX_PAGES = 200;
/** How many products and customers the summary lists. */
export const TOP_N = 10;
/** The event approve_report sends and the Workflow waits for. */
export const APPROVAL_EVENT = "report-approval";
/** How long a computed report waits for an admin before it expires. */
export const APPROVAL_TIMEOUT = "7 days";
/** Step 14: the event tasks/update sends when the user answers the size question, and how long the run waits for it. */
export const CONFIRM_EVENT = "report-confirmation";
export const CONFIRM_TIMEOUT = "1 day";
/** Step 14: a report may cover at most this many years; more than one asks the user to confirm first. */
export const MAX_YEARS = 3;

/** The key of the open size question in the task's inputRequests (unique per report, never reused). */
export const confirmKeyOf = (id: string) => `confirm-${id}`;

export const REPORT_ID = /^RPT-[0-9A-F]{12}$/;
const reportId = z.string().regex(REPORT_ID, "A report id looks like RPT-1A2B3C4D5E6F.");

export function newReportId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return `RPT-${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase()}`;
}

export function currentYear(now = new Date()): number {
  return now.getUTCFullYear();
}

// ---------------------------------------------------------------- what the Workflow is given and sent

/** The Workflow's params: the tenant envelope plus which report and year. Checked again inside the Workflow. */
export const reportParamsSchema = z.object({
  kind: z.literal("sales-report"),
  v: z.literal(1),
  envelope: tenantEnvelopeSchema,
  report_id: reportId,
  year: z.number().int().min(2000).max(2100),
  /** Step 14: the first year covered (year - 2 at most). Missing = one year. */
  first_year: z.number().int().min(2000).max(2100).optional(),
  /** Step 14: true when the size was already confirmed (the plain-tool fallback), so the run does not ask again. */
  confirmed: z.boolean().optional(),
});
export type ReportParams = z.output<typeof reportParamsSchema>;

/** What approve_report sends. approved_by comes from the approver's verified token, never from tool input. */
export const approvalEventSchema = z.object({
  approved_by: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  request_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});
export type ApprovalEvent = z.output<typeof approvalEventSchema>;

/** Step 14: what tasks/update sends when the user answers the size question. `by` is the caller from the verified token. */
export const confirmationEventSchema = z.object({
  confirmed: z.boolean(),
  by: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  request_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});
export type ConfirmationEvent = z.output<typeof confirmationEventSchema>;

/** The first year a report covers. */
export const firstYearOf = (p: Pick<ReportParams, "year" | "first_year">) => p.first_year ?? p.year;

// ---------------------------------------------------------------- the tools' input and output

export const startReportInput = z.object({
  year: z
    .number()
    .int()
    .min(2000)
    .max(2100)
    .optional()
    .describe("The calendar year to report on, e.g. 2026. Leave it out for this year. A year in the future is refused."),
  years: z
    .number()
    .int()
    .min(1)
    .max(MAX_YEARS)
    .optional()
    .describe(`How many years the report covers, ending with year (1 to ${MAX_YEARS}). Leave it out for one year. More than one year is a much bigger report and needs the user's confirmation.`),
  // Step 16: step 14's confirm_large flag is gone (the model could set it by
  // itself). A report over several years is confirmed by the user (confirm.ts).
  ...confirmationFields,
});

export const startReportOutput = z.object({
  report_id: z.string().describe("Pass this to get_report_status (and approve_report once it is ready)."),
  status: z.literal("running"),
  year: z.number(),
  first_year: z.number(),
});
export type StartReportResult = z.output<typeof startReportOutput>;

export const reportStatusInput = z.object({
  report_id: reportId.optional().describe("The report_id start_sales_report returned. Leave it out for your latest report."),
});

export const approveReportInput = z.object({
  report_id: reportId.describe("The report to approve: one in status awaiting_approval (see get_report_status)."),
  // Step 16: publishing is confirmed by the user typing the report id (confirm.ts).
  ...confirmationFields,
});

export const approveReportOutput = z.object({
  report_id: z.string(),
  status: z.literal("approval_sent"),
});

const money = (n: number) => Math.round(n * 100) / 100;

export const reportSummarySchema = z.object({
  year: z.number(),
  first_year: z.number().optional(),
  orders: z.number(),
  lines: z.number(),
  units: z.number(),
  revenue: z.number(),
  months: z.array(z.object({ month: z.string(), orders: z.number(), revenue: z.number() })),
  top_products: z.array(z.object({ product_id: z.number(), name: z.string(), units: z.number(), revenue: z.number() })),
  top_customers: z.array(z.object({ customer_id: z.number(), name: z.string(), orders: z.number(), revenue: z.number() })),
  products_sold: z.number(),
  customers_buying: z.number(),
});
export type ReportSummary = z.output<typeof reportSummarySchema>;

export const REPORT_STATUSES = ["running", "confirming", "awaiting_approval", "published", "refused", "expired", "failed", "cancelled"] as const;
export type ReportStatusName = (typeof REPORT_STATUSES)[number];

export const reportStatusOutput = z.object({
  report_id: z.string(),
  year: z.number(),
  first_year: z.number(),
  status: z
    .enum(REPORT_STATUSES)
    .describe("running, confirming (waits for the user to confirm a report over several years), awaiting_approval (an admin must call approve_report), published, refused, expired, failed or cancelled."),
  finished: z.boolean().describe("true once the report is published, refused, expired, failed or cancelled: no need to check again."),
  size_lines: z.number().nullable().describe("While confirming: how many order lines the report would read."),
  stage: z.string().describe("What the run is doing now, e.g. 'reading orders (page 2)'."),
  run_status: z.string().describe("The Workflow run's own status in Cloudflare (running, waiting, complete, errored, ...)."),
  error: z.string().nullable().describe("Why the run stopped, if it did."),
  requested_by_you: z.boolean(),
  started_at: z.string(),
  published_at: z.string().nullable(),
  summary: reportSummarySchema.nullable().describe("The finished totals; null until the report is computed."),
});
export type ReportStatus = z.output<typeof reportStatusOutput>;

// ---------------------------------------------------------------- 1. the tool records the report

/** Records the report BEFORE the Workflow starts, so every step finds its row. Runs inside forTenant. */
export async function recordReport(db: Queryable, envelope: TenantEnvelope, id: string, year: number, firstYear: number = year): Promise<void> {
  await db.query("INSERT INTO sales_reports (org_id, report_id, requested_by, request_id, year, first_year) VALUES ($1, $2, $3, $4, $5, $6)", [
    assertSafeId("orgId", envelope.orgId),
    id,
    envelope.userId,
    envelope.requestId,
    year,
    firstYear === year ? null : firstYear,
  ]);
}

/** Ends a report that is still going (running or awaiting approval) with a reason. The first reason wins. Runs inside forTenant. */
export async function stopReport(db: Queryable, orgId: string, id: string, status: "refused" | "expired" | "failed" | "cancelled", reason: string): Promise<boolean> {
  const r = await db.query(
    "UPDATE sales_reports SET status = $3, stop_reason = $4, stage = $3, input_key = NULL WHERE org_id = $1 AND report_id = $2 AND status IN ('running', 'confirming', 'awaiting_approval')",
    [assertSafeId("orgId", orgId), id, status, reason.slice(0, 300)],
  );
  return (r.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------- authority at run time

/** null if the person who asked for the report is still a member of the company, otherwise why not. */
export async function recheckRequester(members: MembershipStore, envelope: TenantEnvelope): Promise<string | null> {
  const role = await members.getRole(envelope.orgId, envelope.userId);
  return role === null ? "The person who asked for this report is no longer a member of the company, so the report was stopped." : null;
}

/** null if the approver is (still) an admin of the company, otherwise why not. */
export async function recheckApprover(members: MembershipStore, orgId: string, approverId: string): Promise<string | null> {
  const role = await members.getRole(orgId, approverId);
  if (role === null) return "The person who approved this report is no longer a member of the company, so it was not published.";
  if (!isAdmin(role)) return "The person who approved this report is no longer a company admin, so it was not published.";
  return null;
}

// ---------------------------------------------------------------- 2. the Workflow's steps

export type ReportCheck = { ok: true } | { ok: false; why: "unknown_report" | "not_running" };

/**
 * Step "check the report": the row must exist in the ENVELOPE's company, have
 * been requested by the envelope's user, and still be running. A forged run
 * (another company's report id, or another user) finds nothing and stops.
 */
export async function checkReport(db: Queryable, params: ReportParams): Promise<ReportCheck> {
  const row = (
    await db.query("SELECT status, year, coalesce(first_year, year) AS first_year FROM sales_reports WHERE org_id = $1 AND report_id = $2 AND requested_by = $3", [
      assertSafeId("orgId", params.envelope.orgId),
      params.report_id,
      params.envelope.userId,
    ])
  ).rows[0] as { status: string; year: number; first_year: number } | undefined;
  if (!row || row.year !== params.year || row.first_year !== firstYearOf(params)) return { ok: false, why: "unknown_report" };
  return row.status === "running" ? { ok: true } : { ok: false, why: "not_running" };
}

/** One order line, kept short: it is saved as the step's result. m is the month as YYYYMM (e.g. 202611). */
export type ReportLine = { o: string; m: number; c: number; p: number; q: number; a: number };
/** Where the next page starts: the last line's date, order and product. */
export type PageCursor = { d: string; o: string; p: number };
export type OrdersPage = { lines: ReportLine[]; next: PageCursor | null };

/**
 * Step "read orders page N": up to PAGE_LINES order lines of the year,
 * after `after`, in a fixed order. Read-only apart from the stage text, so
 * running it twice gives the same page. Keyset paging (not OFFSET), so a new
 * order mid-run cannot shift a line from one page to another.
 */
export async function readOrdersPage(db: Queryable, orgId: string, id: string, year: number, after: PageCursor | null, page: number, firstYear: number = year): Promise<OrdersPage> {
  const org = assertSafeId("orgId", orgId);
  await db.query("UPDATE sales_reports SET stage = $3 WHERE org_id = $1 AND report_id = $2 AND status = 'running'", [org, id, `reading orders (page ${page})`]);
  const rows = (
    await db.query(
      `SELECT o.order_id, o.order_date::text AS order_date, (extract(year FROM o.order_date) * 100 + extract(month FROM o.order_date))::int AS month, o.customer_id, i.product_id, i.quantity,
              (i.quantity * i.unit_price)::float8 AS amount
       FROM orders AS o
       JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
       WHERE o.org_id = $1
         AND o.order_date >= make_date($7::int, 1, 1) AND o.order_date < make_date($2::int + 1, 1, 1)
         AND ($3::date IS NULL OR (o.order_date, o.order_id, i.product_id) > ($3::date, $4::text, $5::int))
       ORDER BY o.order_date, o.order_id, i.product_id
       LIMIT $6`,
      [org, year, after?.d ?? null, after?.o ?? null, after?.p ?? null, PAGE_LINES + 1, firstYear],
    )
  ).rows as { order_id: string; order_date: string; month: number; customer_id: number; product_id: number; quantity: number; amount: number }[];
  const more = rows.length > PAGE_LINES;
  const kept = rows.slice(0, PAGE_LINES);
  const last = kept[kept.length - 1];
  return {
    lines: kept.map((r) => ({ o: r.order_id, m: r.month, c: r.customer_id, p: r.product_id, q: r.quantity, a: r.amount })),
    next: more && last ? { d: last.order_date, o: last.order_id, p: last.product_id } : null,
  };
}

/** Totals by id, before names are looked up. */
export type ReportTotals = Omit<ReportSummary, "top_products" | "top_customers"> & {
  top_products: { product_id: number; units: number; revenue: number }[];
  top_customers: { customer_id: number; orders: number; revenue: number }[];
};

/**
 * Step "compute totals": pure arithmetic on the saved pages, so a retry gives
 * exactly the same answer. Money is rounded only at the end.
 */
export function computeTotals(year: number, pages: ReportLine[][], firstYear: number = year): ReportTotals {
  const lines = pages.flat();
  const months = new Map<number, { orders: Set<string>; revenue: number }>();
  const products = new Map<number, { units: number; revenue: number }>();
  const customers = new Map<number, { orders: Set<string>; revenue: number }>();
  const orders = new Set<string>();
  let units = 0;
  let revenue = 0;
  for (const l of lines) {
    orders.add(l.o);
    units += l.q;
    revenue += l.a;
    const m = months.get(l.m) ?? { orders: new Set<string>(), revenue: 0 };
    m.orders.add(l.o);
    m.revenue += l.a;
    months.set(l.m, m);
    const p = products.get(l.p) ?? { units: 0, revenue: 0 };
    p.units += l.q;
    p.revenue += l.a;
    products.set(l.p, p);
    const c = customers.get(l.c) ?? { orders: new Set<string>(), revenue: 0 };
    c.orders.add(l.o);
    c.revenue += l.a;
    customers.set(l.c, c);
  }
  // Ties are broken by id, so the order never depends on Map insertion order.
  const byRevenue = <T extends { revenue: number; id: number }>(a: T, b: T) => b.revenue - a.revenue || a.id - b.id;
  return {
    year,
    ...(firstYear !== year ? { first_year: firstYear } : {}),
    orders: orders.size,
    lines: lines.length,
    units,
    revenue: money(revenue),
    months: [...months.entries()]
      .sort(([a], [b]) => a - b)
      .map(([m, v]) => ({ month: `${Math.floor(m / 100)}-${String(m % 100).padStart(2, "0")}`, orders: v.orders.size, revenue: money(v.revenue) })),
    top_products: [...products.entries()]
      .map(([id, v]) => ({ id, ...v }))
      .sort(byRevenue)
      .slice(0, TOP_N)
      .map((v) => ({ product_id: v.id, units: v.units, revenue: money(v.revenue) })),
    top_customers: [...customers.entries()]
      .map(([id, v]) => ({ id, orders: v.orders.size, revenue: v.revenue }))
      .sort(byRevenue)
      .slice(0, TOP_N)
      .map((v) => ({ customer_id: v.id, orders: v.orders, revenue: money(v.revenue) })),
    products_sold: products.size,
    customers_buying: customers.size,
  };
}

/**
 * Step "save report": adds this company's product and customer names to the
 * totals and saves the summary, moving the report to awaiting_approval.
 * Idempotent: the UPDATE only applies while the report is still running, and
 * a retry after it already applied returns the summary that was saved.
 */
export async function saveReport(db: Queryable, orgId: string, id: string, totals: ReportTotals): Promise<{ saved: boolean; summary: ReportSummary }> {
  const org = assertSafeId("orgId", orgId);
  const productIds = totals.top_products.map((p) => p.product_id);
  const customerIds = totals.top_customers.map((c) => c.customer_id);
  const productNames = new Map(
    ((await db.query("SELECT product_id, name FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])", [org, productIds])).rows as { product_id: number; name: string }[]).map((r) => [
      r.product_id,
      r.name,
    ]),
  );
  const customerNames = new Map(
    ((await db.query("SELECT customer_id, name FROM customers WHERE org_id = $1 AND customer_id = ANY($2::int[])", [org, customerIds])).rows as { customer_id: number; name: string }[]).map(
      (r) => [r.customer_id, r.name],
    ),
  );
  const summary: ReportSummary = {
    ...totals,
    top_products: totals.top_products.map((p) => ({ ...p, name: productNames.get(p.product_id) ?? `product ${p.product_id}` })),
    top_customers: totals.top_customers.map((c) => ({ ...c, name: customerNames.get(c.customer_id) ?? `customer ${c.customer_id}` })),
  };
  const r = await db.query(
    "UPDATE sales_reports SET summary = $3::jsonb, status = 'awaiting_approval', stage = 'waiting for approval', computed_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'running'",
    [org, id, JSON.stringify(summary)],
  );
  if ((r.rowCount ?? 0) > 0) return { saved: true, summary };
  const existing = (await db.query("SELECT summary FROM sales_reports WHERE org_id = $1 AND report_id = $2", [org, id])).rows[0] as { summary: unknown } | undefined;
  const parsed = reportSummarySchema.safeParse(existing?.summary);
  return { saved: false, summary: parsed.success ? parsed.data : summary };
}

/** Step "publish report": awaiting_approval -> published, once. A retry finds it published already and changes nothing. */
export async function publishReport(db: Queryable, orgId: string, id: string, approvedBy: string): Promise<boolean> {
  const r = await db.query(
    "UPDATE sales_reports SET status = 'published', stage = 'published', approved_by = $3, published_at = now() WHERE org_id = $1 AND report_id = $2 AND status = 'awaiting_approval'",
    [assertSafeId("orgId", orgId), id, approvedBy],
  );
  return (r.rowCount ?? 0) > 0;
}

// ---------------------------------------------------------------- step 14: confirming a big report

/** Step "count orders": how many order lines the report would read. Read-only, so a retry gives the same number. */
export async function countLines(db: Queryable, orgId: string, firstYear: number, year: number): Promise<number> {
  const r = await db.query(
    `SELECT count(*)::int AS n FROM orders AS o JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
     WHERE o.org_id = $1 AND o.order_date >= make_date($2::int, 1, 1) AND o.order_date < make_date($3::int + 1, 1, 1)`,
    [assertSafeId("orgId", orgId), firstYear, year],
  );
  return (r.rows[0] as { n: number }).n;
}

/** Step "ask to confirm": running -> confirming, with the open question's key and the size. Guarded, so a retry changes nothing. */
export async function askToConfirm(db: Queryable, orgId: string, id: string, lines: number): Promise<void> {
  await db.query(
    "UPDATE sales_reports SET status = 'confirming', stage = 'waiting for your confirmation', input_key = $3, size_lines = $4 WHERE org_id = $1 AND report_id = $2 AND status = 'running'",
    [assertSafeId("orgId", orgId), id, confirmKeyOf(id), lines],
  );
}

/** Step "resume after confirmation": confirming -> running. Guarded, so a retry changes nothing. */
export async function resumeReport(db: Queryable, orgId: string, id: string): Promise<void> {
  await db.query("UPDATE sales_reports SET status = 'running', stage = 'confirmed', input_key = NULL WHERE org_id = $1 AND report_id = $2 AND status = 'confirming'", [
    assertSafeId("orgId", orgId),
    id,
  ]);
}

/** The elicitation form the user sees for a report over several years (a standard elicitation/create request). */
export function confirmationRequest(row: Pick<ReportRow, "report_id" | "first_year" | "year" | "size_lines">) {
  return {
    method: "elicitation/create" as const,
    params: {
      mode: "form" as const,
      message: `The sales report ${row.report_id} covers ${row.year - row.first_year + 1} years (${row.first_year} to ${row.year}) and would read ${row.size_lines ?? "many"} order lines. Run it?`,
      requestedSchema: {
        type: "object" as const,
        properties: { confirm: { type: "boolean" as const, title: "Run this report", description: "Yes runs the report; No cancels it." } },
        required: ["confirm"],
      },
    },
  };
}

// ---------------------------------------------------------------- 3. the tools read it back

export type ReportRow = {
  report_id: string;
  year: number;
  first_year: number;
  input_key: string | null;
  size_lines: number | null;
  updated_at: string;
  status: ReportStatusName;
  stage: string;
  requested_by: string;
  stop_reason: string | null;
  summary: unknown;
  started_at: string;
  published_at: string | null;
};

/**
 * One report of the caller's company (org_id = $1 AND row-level security).
 * Without an id: the caller's own latest report. Members see the reports
 * they asked for; admins see every report of their company (they approve
 * them). Anything else, including another company's id, is "not found".
 */
export async function findReport(db: Queryable, orgId: string, userId: string, role: string, id?: string): Promise<ReportRow> {
  const row = (
    await db.query(
      `SELECT report_id, year, coalesce(first_year, year) AS first_year, status, stage, requested_by, stop_reason, summary, input_key, size_lines,
              to_char(updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS updated_at,
              to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at,
              to_char(published_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS published_at
       FROM sales_reports
       WHERE org_id = $1 AND ($2::text IS NULL OR report_id = $2) AND ($2::text IS NOT NULL OR requested_by = $3)
       ORDER BY created_at DESC LIMIT 1`,
      [assertSafeId("orgId", orgId), id ?? null, userId],
    )
  ).rows[0] as ReportRow | undefined;
  if (!row || (row.requested_by !== userId && !isAdmin(role))) {
    throw new OrderInputError(id ? `Report ${id} was not found among your company's reports. Check the id that start_sales_report returned.` : "You have not started any report yet. Use start_sales_report first.");
  }
  return row;
}

/** What Cloudflare says about the Workflow run (or null if it could not be read). */
export type RunInfo = { status: string; error: string | null } | null;

/** The row and the run, merged into one answer for the model. A run that Cloudflare says errored is shown as failed even before the row says so. */
export function reportStatusOf(row: ReportRow, run: RunInfo, userId: string): ReportStatus {
  const runFailed = run !== null && (run.status === "errored" || run.status === "terminated");
  const going = row.status === "running" || row.status === "confirming" || row.status === "awaiting_approval";
  const status: ReportStatusName = going && runFailed ? "failed" : row.status;
  const parsed = reportSummarySchema.safeParse(row.summary);
  const error = row.stop_reason ?? (runFailed ? `The report run ${run.status === "terminated" ? "was stopped" : "failed after its retries"}${run.error ? ` (${run.error})` : ""}. Start a new report.` : null);
  return {
    report_id: row.report_id,
    year: row.year,
    first_year: row.first_year,
    status,
    finished: status !== "running" && status !== "confirming" && status !== "awaiting_approval",
    size_lines: status === "confirming" ? row.size_lines : null,
    stage: status === "failed" && row.status !== "failed" ? "failed" : row.stage,
    run_status: run?.status ?? "unknown",
    error,
    requested_by_you: row.requested_by === userId,
    started_at: row.started_at,
    published_at: row.published_at,
    summary: parsed.success ? parsed.data : null,
  };
}

// ---------------------------------------------------------------- short text for the model

export function startedAsText(r: StartReportResult): string {
  return `Sales report ${r.report_id} for ${r.first_year === r.year ? r.year : `${r.first_year} to ${r.year}`} started. It runs in the background: call get_report_status with report_id ${r.report_id} every few seconds until its status is awaiting_approval, then a company admin approves it with approve_report.`;
}

export function reportStatusAsText(s: ReportStatus): string {
  const period = s.first_year === s.year ? `${s.year}` : `${s.first_year}-${s.year}`;
  const head = `Report ${s.report_id} (${period}): ${s.status}, ${s.stage}.`;
  if (s.status === "running") return `${head} Check again in a few seconds.`;
  if (s.status === "confirming") return `${head} It would read ${s.size_lines ?? "many"} order lines and waits for the user to confirm.`;
  if (s.status === "refused" || s.status === "expired" || s.status === "failed" || s.status === "cancelled") return `${head} ${s.error ?? ""}`.trim();
  const sum = s.summary;
  const totals = sum
    ? ` ${sum.orders} orders, ${sum.units} units, revenue ${sum.revenue}. Best month: ${[...sum.months].sort((a, b) => b.revenue - a.revenue)[0]?.month ?? "none"}. Top product: ${sum.top_products[0]?.name ?? "none"}. Top customer: ${sum.top_customers[0]?.name ?? "none"}.`
    : "";
  const next = s.status === "awaiting_approval" ? " It waits for a company admin to call approve_report before it is published." : ` Published ${s.published_at}.`;
  return `${head}${totals}${next}`;
}

export function approvalSentAsText(id: string): string {
  return `Approval sent for report ${id}. The run checks your rights again and publishes it within a few seconds; call get_report_status to confirm it is published.`;
}
