// Step 13: the Cloudflare edge of the sales reports. The ONLY file that
// touches the Workflow binding. What each step does is plain TypeScript in
// reports.ts; this file only says which steps run, in which order, with
// which retries.
//
//   start_sales_report -> reportRuns().start() -> SALES_REPORT.create({ id: report_id, params })
//   Cloudflare         -> SalesReportWorkflow.run(event, step)
//   approve_report     -> reportRuns().approve() -> instance.sendEvent(report-approval)
//   get_report_status  -> reportRuns().status()  -> instance.status()
//
// DURABLE EXECUTION in one sentence: every step.do() result is saved by
// Cloudflare, so if the Worker crashes or is redeployed mid-run, the run
// resumes and finished steps are NOT run again: their saved result is
// returned instead. That is why each step must be safe to repeat (it may
// have done its work and crashed before its result was saved).

import { env, WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep, type WorkflowStepConfig } from "cloudflare:workers";
import { billingRoute, forTenant } from "./db";
import { planStoppedSince, reportStartedAt } from "./billing";
import { withSpan } from "./observability";
import { d1MembershipStore } from "./membership-d1";
import { neonTenantDirectory } from "./tenant-directory";
import { logPrefix, type MembershipStore, type TenantEnvelope } from "./tenant";
import type { Queryable } from "./db";
import {
  APPROVAL_EVENT,
  APPROVAL_TIMEOUT,
  CONFIRM_EVENT,
  CONFIRM_TIMEOUT,
  MAX_PAGES,
  askToConfirm,
  confirmationEventSchema,
  countLines,
  firstYearOf,
  resumeReport,
  approvalEventSchema,
  checkReport,
  computeTotals,
  publishReport,
  readOrdersPage,
  recheckApprover,
  recheckRequester,
  reportParamsSchema,
  saveReport,
  stopReport,
  type ApprovalEvent,
  type ConfirmationEvent,
  type OrdersPage,
  type PageCursor,
  type ReportLine,
  type ReportParams,
  type RunInfo,
} from "./reports";

/** Database steps: up to 3 retries, 10 s, 20 s, 40 s apart (Neon may be waking up), and at most 1 minute per attempt. */
const DB_STEP: WorkflowStepConfig = { retries: { limit: 3, delay: "10 seconds", backoff: "exponential" }, timeout: "1 minute" };

/** What the run's steps need from the outside world. */
export type ReportDeps = {
  members: MembershipStore;
  /** Runs fn inside forTenant for the envelope's company, via the tenant router (so row-level security applies). */
  withCompany: <T>(envelope: TenantEnvelope, fn: (db: Queryable) => Promise<T>) => Promise<T>;
  /** Step 20: did the company's plan go down after this report was requested? The reason, or null. Optional for older fakes. */
  planStopped?: (envelope: TenantEnvelope, reportId: string) => Promise<string | null>;
};

export function reportDeps(): ReportDeps {
  return {
    members: d1MembershipStore(env.AUTH_DB),
    async withCompany(envelope, fn) {
      // The company comes ONLY from the run's params (the envelope). Its tier
      // decides which database the steps reach, exactly like a tool call.
      const placement = await neonTenantDirectory().placementOf(envelope.orgId);
      return forTenant({ orgId: envelope.orgId, ...placement, requestId: envelope.requestId }, fn);
    },
    // Step 20: the report's start time (its company's database) against the
    // plan's last downgrade (the SHARED database, where billing rows live).
    async planStopped(envelope, reportId) {
      const placement = await neonTenantDirectory().placementOf(envelope.orgId);
      const startedAt = await forTenant({ orgId: envelope.orgId, ...placement, requestId: envelope.requestId }, (db) => reportStartedAt(db, envelope.orgId, reportId), { readOnly: true });
      if (!startedAt) return null;
      return forTenant(billingRoute(envelope), (db) => planStoppedSince(db, envelope.orgId, startedAt), { readOnly: true });
    },
  };
}

/** How the run ended (also the run's output, visible in the Cloudflare dashboard). */
export type ReportRunResult = { report_id: string; outcome: "published" | "refused" | "expired" | "failed" | "cancelled" | "ignored"; reason?: string };

/**
 * The generate_sales_report Workflow. Its params are the tenant envelope and
 * the report; every step runs for THAT company only.
 */
export class SalesReportWorkflow extends WorkflowEntrypoint<Env, unknown> {
  override async run(event: Readonly<WorkflowEvent<unknown>>, step: WorkflowStep): Promise<ReportRunResult> {
    return runSalesReport(event.payload, step, reportDeps());
  }
}

/** The steps, in order. Exported so the order and the rules are easy to read in one place. */
export async function runSalesReport(raw: unknown, step: WorkflowStep, deps: ReportDeps): Promise<ReportRunResult> {
  const parsed = reportParamsSchema.safeParse(raw);
  if (!parsed.success) {
    // Not made by start_sales_report: nothing to do, and retrying cannot help.
    console.log("[reports] ignored a run whose params are not a valid sales report");
    return { report_id: "unknown", outcome: "ignored", reason: "invalid params" };
  }
  const params: ReportParams = parsed.data;
  const { envelope, report_id: id, year } = params;
  const firstYear = firstYearOf(params);
  const org = envelope.orgId;
  const log = (line: string) => console.log(`[${logPrefix(envelope)}report:${id}] ${line}`);

  try {
    // 1. The row must be THIS company's and THIS user's, and still running.
    //    A forged run (another company's report id) stops here, writing nothing.
    const check = await step.do("check the report", DB_STEP, async () => {
      const refusal = await recheckRequester(deps.members, envelope);
      if (refusal) {
        await deps.withCompany(envelope, (db) => stopReport(db, org, id, "refused", refusal));
        return { ok: false as const, why: refusal };
      }
      const found = await deps.withCompany(envelope, (db) => checkReport(db, params));
      return found.ok ? { ok: true as const, why: "" } : { ok: false as const, why: found.why };
    });
    if (!check.ok) {
      log(`stopped before reading: ${check.why}`);
      return { report_id: id, outcome: check.why === "unknown_report" || check.why === "not_running" ? "ignored" : "refused", reason: check.why };
    }

    // 1b. STEP 14: a report over more than one year asks the user first (the
    //     task's input_required status), unless the plain-tool fallback
    //     already had the user confirm (params.confirmed).
    if (firstYear < year && !params.confirmed) {
      const lines = await step.do("count orders", DB_STEP, () => deps.withCompany(envelope, (db) => countLines(db, org, firstYear, year)));
      await step.do("ask to confirm", DB_STEP, () => deps.withCompany(envelope, (db) => askToConfirm(db, org, id, lines)));
      log(`asked to confirm ${lines} lines`);
      let answer: ConfirmationEvent;
      try {
        const event = await step.waitForEvent<ConfirmationEvent>("wait for confirmation", { type: CONFIRM_EVENT, timeout: CONFIRM_TIMEOUT });
        const ok = confirmationEventSchema.safeParse(event.payload);
        // The answer must come from the SAME user who asked for the report
        // (tasks/update already checked company and user; checked again here).
        answer = ok.success && ok.data.by === envelope.userId ? ok.data : { confirmed: false, by: "", request_id: "invalid" };
      } catch {
        await step.do("cancel: no answer", DB_STEP, () =>
          deps.withCompany(envelope, (db) => stopReport(db, org, id, "cancelled", `Nobody confirmed the report within ${CONFIRM_TIMEOUT}, so it was cancelled.`)),
        );
        return { report_id: id, outcome: "cancelled", reason: "no answer" };
      }
      // AUTHORITY AT RUN TIME: the user may have been removed while the run waited.
      const decided = await step.do("check the answer", DB_STEP, async () => {
        const refusal = await recheckRequester(deps.members, envelope);
        const reason = refusal
          ? "The person who asked for this report was removed from the company while it waited for their answer, so it was cancelled."
          : answer.request_id === "invalid"
            ? "The answer did not come from the person who asked for the report, so it was cancelled."
            : !answer.confirmed
              ? "You chose not to run this report, so it was cancelled."
              : null;
        if (reason) {
          await deps.withCompany(envelope, (db) => stopReport(db, org, id, "cancelled", reason));
          return { go: false as const, reason };
        }
        await deps.withCompany(envelope, (db) => resumeReport(db, org, id));
        return { go: true as const, reason: "" };
      });
      if (!decided.go) {
        log("cancelled at the size question");
        return { report_id: id, outcome: "cancelled", reason: decided.reason };
      }
    }

    // 2. Read the year's order lines, one page per step. Each page's lines are
    //    saved by Cloudflare, so a crash on page 3 re-reads only page 3.
    const pages: ReportLine[][] = [];
    let after: PageCursor | null = null;
    for (let page = 1; ; page++) {
      if (page > MAX_PAGES) {
        await step.do("refuse: too many orders", DB_STEP, () =>
          deps.withCompany(envelope, (db) => stopReport(db, org, id, "failed", `The year has more than ${MAX_PAGES * 100} order lines, more than one report can hold. Ask for a smaller report.`)),
        );
        return { report_id: id, outcome: "failed", reason: "too many orders" };
      }
      const cursor: PageCursor | null = after;
      const result: OrdersPage = await step.do<OrdersPage>(`read orders page ${page}`, DB_STEP, (): Promise<OrdersPage> => deps.withCompany(envelope, (db) => readOrdersPage(db, org, id, year, cursor, page, firstYear)));
      pages.push(result.lines);
      after = result.next;
      if (!after) break;
    }

    // 3. Pure arithmetic on the saved pages: the same pages always give the same totals.
    const totals = await step.do("compute totals", async () => computeTotals(year, pages, firstYear));

    // 4. Save the summary. Saving is a WRITE, so the requester's membership is
    //    checked again first: someone removed mid-run gets no report.
    const saved = await step.do("save report", DB_STEP, async () => {
      // Step 20: and the plan is checked again: a cancellation since the report
      // was requested stops it here, before the summary is written.
      const refusal = (await recheckRequester(deps.members, envelope)) ?? (deps.planStopped ? await deps.planStopped(envelope, id) : null);
      if (refusal) {
        await deps.withCompany(envelope, (db) => stopReport(db, org, id, "refused", refusal));
        return { ok: false as const, reason: refusal };
      }
      await deps.withCompany(envelope, (db) => saveReport(db, org, id, totals));
      return { ok: true as const, reason: "" };
    });
    if (!saved.ok) {
      log("refused before saving: the requester lost access");
      return { report_id: id, outcome: "refused", reason: saved.reason };
    }
    log(`computed: ${totals.orders} orders in ${pages.length} page(s); waiting for approval`);

    // 5. Wait for an admin's approval. While it waits the run is paused: it
    //    uses no CPU and costs nothing, and it survives redeploys. If nobody
    //    approves within APPROVAL_TIMEOUT, waitForEvent throws and the report expires.
    let approval: ApprovalEvent;
    try {
      const event = await step.waitForEvent<ApprovalEvent>("wait for approval", { type: APPROVAL_EVENT, timeout: APPROVAL_TIMEOUT });
      const ok = approvalEventSchema.safeParse(event.payload);
      if (!ok.success) {
        await step.do("refuse: bad approval", DB_STEP, () => deps.withCompany(envelope, (db) => stopReport(db, org, id, "refused", "The approval message was not valid, so the report was not published.")));
        return { report_id: id, outcome: "refused", reason: "bad approval" };
      }
      approval = ok.data;
    } catch {
      await step.do("expire report", DB_STEP, () =>
        deps.withCompany(envelope, (db) => stopReport(db, org, id, "expired", `Nobody approved the report within ${APPROVAL_TIMEOUT}. Start a new report if it is still needed.`)),
      );
      log("expired: no approval in time");
      return { report_id: id, outcome: "expired" };
    }

    // 6. Publish. AUTHORITY AT RUN TIME: right before publishing, re-check in
    //    the auth database that the approver is STILL an admin of THIS company
    //    (from the envelope, never from the event) and the requester is STILL
    //    a member. If either lost the right, the report is refused, not published.
    const published = await step.do("publish report", DB_STEP, async () => {
      const refusal = (await recheckApprover(deps.members, org, approval.approved_by)) ?? (await recheckRequester(deps.members, envelope));
      if (refusal) {
        await deps.withCompany(envelope, (db) => stopReport(db, org, id, "refused", refusal));
        return { ok: false as const, reason: refusal };
      }
      await deps.withCompany(envelope, (db) => publishReport(db, org, id, approval.approved_by));
      return { ok: true as const, reason: "" };
    });
    log(published.ok ? "published" : "refused at publish: a right was lost");
    return published.ok ? { report_id: id, outcome: "published" } : { report_id: id, outcome: "refused", reason: published.reason };
  } catch (error) {
    // A step failed even after its retries. Record it, so get_report_status
    // explains what happened, then fail the run so Cloudflare shows it errored.
    // Only the error's name is logged, never its message (it could quote rows).
    console.error(`[${logPrefix(envelope)}report:${id}] run failed`, (error as Error).name);
    await step.do("mark failed", DB_STEP, () =>
      deps.withCompany(envelope, (db) => stopReport(db, org, id, "failed", "A step of the report kept failing (the database could not be reached), so the report stopped. Start a new report.")),
    );
    throw error;
  }
}

/** What the tools need from the Workflow binding. */
export type ReportRuns = {
  /** Starts the run; its instance id IS the report id. */
  start(params: ReportParams): Promise<void>;
  /** The run's status in Cloudflare, or null if it cannot be read. */
  status(id: string): Promise<RunInfo>;
  /** Sends the approval event to the run. */
  approve(id: string, event: ApprovalEvent): Promise<void>;
  /** Step 14: sends the user's answer to the size question (tasks/update). */
  confirm(id: string, event: ConfirmationEvent): Promise<void>;
  /** Step 14: terminates the run (tasks/cancel). */
  cancel(id: string): Promise<void>;
};

export function reportRuns(workflow: Workflow): ReportRuns {
  // Step 17: every call to the Workflow is a "workflow.call" span in the request's trace.
  const span = <T>(action: string, reportId: string, fn: () => Promise<T>) =>
    withSpan("workflow.call", { "workflow.action": action, workflow: "sales-report", report_id: reportId }, fn);
  return {
    async start(params) {
      await span("start", params.report_id, () => workflow.create({ id: params.report_id, params }));
    },
    async status(id) {
      try {
        const s = await span("status", id, async () => (await workflow.get(id)).status());
        // Only the error's NAME: the message is ours, but could in theory quote data.
        return { status: s.status, error: s.error ? s.error.name : null };
      } catch {
        return null;
      }
    },
    async approve(id, event) {
      await span("approve", id, async () => (await workflow.get(id)).sendEvent({ type: APPROVAL_EVENT, payload: event }));
    },
    async confirm(id, event) {
      await span("confirm", id, async () => (await workflow.get(id)).sendEvent({ type: CONFIRM_EVENT, payload: event }));
    },
    async cancel(id) {
      await span("cancel", id, async () => (await workflow.get(id)).terminate());
    },
  };
}
