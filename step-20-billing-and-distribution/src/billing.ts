// Step 20: PLANS, USAGE AND STRIPE, as plain TypeScript (no Cloudflare bindings).
//
// Book lesson 17.9 and lesson 20.15 ("Where does the check of who has paid go?"):
//   - the SERVER decides on every tool call whether the company's plan allows
//     it (tool-guard.ts calls chargeCall below), never the model or a widget;
//   - usage is counted on the server, per company, in ONE Durable Object named
//     org:<orgId> (user-state-do.ts, CompanyUsage), which counts one call at a
//     time, so twenty calls at once cannot go past the limit;
//   - payment happens on Stripe's own Checkout page, outside the chat; the plan
//     changes only when Stripe's signed webhook says so (applyStripeEvent).
//
// The company always comes from the verified token (tool calls) or from OUR
// stored checkout record (webhooks), never from tool input, Stripe metadata or
// anything a browser sent.

import { z } from "zod";
import type { Queryable } from "./db";
import { assertSafeId } from "./tenant";

// ---------------------------------------------------------------- the three plans

export type Plan = "free" | "pro" | "team";
export const PLAN_NAMES = ["free", "pro", "team"] as const;

/**
 * Units per calendar month (UTC). A unit is one tool call; the costly tools
 * cost more (unitsFor). Prices are in US dollars per month, paid on Stripe.
 * Why these numbers (NOTES.md): Cloudflare's and Neon's free plans give about
 * 100,000 requests and 100,000 Hyperdrive queries a day per account, 3,000
 * Workflow steps a day and 100 Neon CU-hours a month, so many Free and Pro
 * companies fit inside them; one Pro customer alone pays for Workers Paid ($5).
 */
export const PLANS: Record<Plan, { title: string; monthlyUnits: number; priceUsd: number; rank: number }> = {
  free: { title: "Free", monthlyUnits: 300, priceUsd: 0, rank: 0 },
  pro: { title: "Pro", monthlyUnits: 3_000, priceUsd: 19, rank: 1 },
  team: { title: "Team", monthlyUnits: 15_000, priceUsd: 49, rank: 2 },
};

/**
 * Tools that cost nothing: at the limit you can always see your plan and
 * start an upgrade (a limit that blocked the upgrade would be a dead end).
 */
const FREE_TOOLS = new Set(["get_my_plan", "upgrade_plan"]);
/** A sales report reads every order of a year: the costliest work on this server. */
export const REPORT_UNITS_PER_YEAR = 50;
/** A bulk import costs one unit per this many rows (plus the call itself). */
export const IMPORT_ROWS_PER_UNIT = 50;
/** An action that uses at least this share of the monthly limit is confirmed by a person first. */
export const LARGE_SHARE = 0.1;

/** How many units ONE tool call costs. Arguments are only counted, never trusted for anything else. */
export function unitsFor(tool: string, args: unknown): number {
  if (FREE_TOOLS.has(tool)) return 0;
  const a = (args && typeof args === "object" ? args : {}) as Record<string, unknown>;
  if (tool === "start_sales_report" || tool === "generate_sales_report") {
    const years = typeof a.years === "number" && Number.isInteger(a.years) ? Math.min(Math.max(a.years, 1), 3) : 1;
    return REPORT_UNITS_PER_YEAR * years;
  }
  if (tool === "bulk_import_orders" && typeof a.csv === "string") {
    const rows = Math.max(a.csv.split(/\r?\n/).filter((l) => l.trim() !== "").length - 1, 0);
    return 1 + Math.ceil(rows / IMPORT_ROWS_PER_UNIT);
  }
  return 1;
}

/** True when this many units is a large share of the plan's month (LARGE_SHARE or more). */
export function isLargeShare(units: number, plan: Plan): boolean {
  return units >= PLANS[plan].monthlyUnits * LARGE_SHARE;
}

/** The usage period: the calendar month in UTC, e.g. "2026-12". */
export function monthKey(now: number): string {
  return new Date(now).toISOString().slice(0, 7);
}

// ---------------------------------------------------------------- the company's plan (Neon, shared database)

export const companyPlanSchema = z.object({
  plan: z.enum(PLAN_NAMES),
  has_subscription: z.boolean(),
});
export type CompanyPlan = z.output<typeof companyPlanSchema>;

/** The company's plan. No row means Free. Runs inside forTenant on the SHARED database (billingRoute). */
export async function readPlan(db: Queryable, orgId: string): Promise<CompanyPlan> {
  const row = (await db.query("SELECT plan, stripe_subscription_id FROM company_plans WHERE org_id = $1", [assertSafeId("orgId", orgId)])).rows[0] as
    | { plan: Plan; stripe_subscription_id: string | null }
    | undefined;
  return companyPlanSchema.parse({ plan: row?.plan ?? "free", has_subscription: Boolean(row?.stripe_subscription_id) });
}

// ---------------------------------------------------------------- usage counter (stored in the company's Durable Object)

/** Storage subset (Durable Object storage in production, a Map in unit tests). */
export interface UsageStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
}

export type UsageDecision = { allowed: boolean; used: number; limit: number; month: string };

const usedSchema = z.number().int().min(0);

async function usedIn(storage: UsageStorage, month: string): Promise<number> {
  const parsed = usedSchema.safeParse(await storage.get(`usage:${month}`));
  return parsed.success ? parsed.data : 0;
}

/**
 * Takes `units` from this month's allowance if they fit. A Durable Object runs
 * one call at a time, so read-check-write here is atomic: two calls can never
 * both take the last unit.
 */
export async function takeUnits(storage: UsageStorage, month: string, units: number, limit: number): Promise<UsageDecision> {
  const used = await usedIn(storage, month);
  if (units > 0 && used + units > limit) return { allowed: false, used, limit, month };
  if (units > 0) await storage.put(`usage:${month}`, used + units);
  return { allowed: true, used: used + units, limit, month };
}

/** Gives units back (the call asked for confirmation, was refused or failed): only work that ran is counted. */
export async function refundUnits(storage: UsageStorage, month: string, units: number): Promise<void> {
  if (units <= 0) return;
  const used = await usedIn(storage, month);
  await storage.put(`usage:${month}`, Math.max(used - units, 0));
}

export async function readUsage(storage: UsageStorage, month: string): Promise<number> {
  return usedIn(storage, month);
}

/** What the guard and get_my_plan need from the company's usage object. */
export type UsageApi = {
  takeUnits(month: string, units: number, limit: number): Promise<UsageDecision>;
  refundUnits(month: string, units: number): Promise<void>;
  readUsage(month: string): Promise<number>;
};

// ---------------------------------------------------------------- messages

/** The recoverable error when the month's units are used up. Says "was not run" so the audit records "refused". */
export function limitReachedText(tool: string, d: UsageDecision, plan: Plan, upgrade: string | null, units: number): string {
  const p = PLANS[plan];
  const next = d.month === monthKey(Date.now()) ? "on the 1st of next month (UTC)" : "next month";
  return (
    `${tool} was not run: your company's ${p.title} plan allows ${d.limit} units a month and ${d.used} are used this month (${d.month}); this call needs ${units}. ` +
    `Nothing was changed. The allowance resets ${next}.` +
    (upgrade ? ` A company owner or admin can upgrade outside the chat: ${upgrade} (or ask to upgrade, and the server opens Stripe's own page).` : " Ask a company owner or admin about a bigger plan.")
  );
}

export const myPlanOutput = z.object({
  plan: z.enum(PLAN_NAMES),
  plan_title: z.string(),
  month: z.string(),
  units_used: z.number().int(),
  units_limit: z.number().int(),
  units_left: z.number().int(),
  price_usd_per_month: z.number(),
  plans: z.array(z.object({ plan: z.enum(PLAN_NAMES), title: z.string(), monthly_units: z.number().int(), price_usd_per_month: z.number() })),
  /** A plain link that opens Stripe Checkout OUTSIDE the chat (owners and admins). */
  upgrade_url: z.string().nullable(),
  can_upgrade: z.boolean(),
});
export type MyPlan = z.output<typeof myPlanOutput>;

export function myPlan(current: CompanyPlan, used: number, month: string, upgradeUrl: string | null, canUpgrade: boolean): MyPlan {
  const p = PLANS[current.plan];
  return myPlanOutput.parse({
    plan: current.plan,
    plan_title: p.title,
    month,
    units_used: used,
    units_limit: p.monthlyUnits,
    units_left: Math.max(p.monthlyUnits - used, 0),
    price_usd_per_month: p.priceUsd,
    plans: PLAN_NAMES.map((name) => ({ plan: name, title: PLANS[name].title, monthly_units: PLANS[name].monthlyUnits, price_usd_per_month: PLANS[name].priceUsd })),
    upgrade_url: upgradeUrl,
    can_upgrade: canUpgrade && current.plan !== "team",
  });
}

export function myPlanAsText(p: MyPlan): string {
  const head = `Your company is on the ${p.plan_title} plan: ${p.units_used} of ${p.units_limit} units used in ${p.month} (${p.units_left} left). A tool call is 1 unit, a sales report ${REPORT_UNITS_PER_YEAR} per year covered, a bulk import 1 per ${IMPORT_ROWS_PER_UNIT} rows.`;
  if (!p.upgrade_url) return head;
  return p.can_upgrade ? `${head} To upgrade, open ${p.upgrade_url} (payment happens on Stripe's page, outside the chat) or ask to upgrade.` : head;
}

// ---------------------------------------------------------------- Stripe Checkout (server side, for the signed-in company)

export const upgradeInput = z.object({
  plan: z.enum(["pro", "team"]).describe("The plan to upgrade to: pro (3,000 units a month, $19) or team (15,000 units a month, $49)."),
});

/** The few Stripe API calls the server makes. The real one uses fetch (handler.ts); tests use a fake. */
export interface StripeApi {
  createCheckoutSession(input: { price: string; customer: string | null; successUrl: string; cancelUrl: string; reference: string }): Promise<{ id: string; url: string }>;
}

export type Prices = { pro: string; team: string };

export class BillingError extends Error {}

/**
 * Creates a Checkout session for the SIGNED-IN company, only for an owner or
 * admin (the role re-read from the membership table this request), and records
 * the session id against that company in Neon BEFORE returning the link. Runs
 * the database part inside forTenant on the shared database (`withBilling`).
 */
export async function startCheckout(
  deps: { stripe: StripeApi; prices: Prices | null; withBilling: <T>(fn: (db: Queryable) => Promise<T>) => Promise<T>; baseUrl: string },
  who: { orgId: string; userId: string; isAdmin: boolean },
  plan: "pro" | "team",
): Promise<{ session_id: string; url: string; plan: "pro" | "team" }> {
  if (!who.isAdmin) throw new BillingError("Not allowed (403): only a company owner or admin can upgrade the plan. Ask an owner or admin of your company.");
  if (!deps.prices) throw new BillingError("Upgrades are not set up on this server yet (no Stripe prices). Nothing was changed.");
  const current = await deps.withBilling((db) => readPlan(db, who.orgId));
  if (PLANS[current.plan].rank >= PLANS[plan].rank) throw new BillingError(`Your company is already on the ${PLANS[current.plan].title} plan, so there is nothing to upgrade to with ${plan}.`);
  const customer = await deps.withBilling(async (db) => {
    const row = (await db.query("SELECT stripe_customer_id FROM company_plans WHERE org_id = $1", [who.orgId])).rows[0] as { stripe_customer_id: string | null } | undefined;
    return row?.stripe_customer_id ?? null;
  });
  const session = await deps.stripe.createCheckoutSession({
    price: deps.prices[plan],
    customer,
    successUrl: `${deps.baseUrl}/billing/done`,
    cancelUrl: `${deps.baseUrl}/billing/cancelled`,
    // Stripe shows this in its dashboard. The webhook NEVER trusts it: it finds
    // the company from the checkout_sessions row recorded below.
    reference: who.orgId,
  });
  if (!/^cs_(test|live)_[A-Za-z0-9]{1,250}$/.test(session.id) || !/^https:\/\/checkout\.stripe\.com\//.test(session.url)) {
    throw new BillingError("Stripe returned an unexpected checkout session. Nothing was changed. Try again.");
  }
  await deps.withBilling((db) =>
    db.query("INSERT INTO checkout_sessions (org_id, session_id, plan, created_by) VALUES ($1, $2, $3, $4)", [assertSafeId("orgId", who.orgId), session.id, plan, who.userId]),
  );
  return { session_id: session.id, url: session.url, plan };
}

// ---------------------------------------------------------------- the Stripe webhook

/** Stripe-Signature: "t=<seconds>,v1=<hex HMAC-SHA256 of `${t}.${body}`>" (docs.stripe.com/webhooks). */
export async function verifyStripeSignature(body: string, header: string | null, secret: string, nowSeconds: number, toleranceSeconds = 300): Promise<boolean> {
  if (!header || !secret) return false;
  const parts = header.split(",").map((p) => p.trim().split("=") as [string, string]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  const signatures = parts.filter(([k]) => k === "v1").map(([, v]) => v);
  if (!Number.isInteger(t) || signatures.length === 0) return false;
  if (Math.abs(nowSeconds - t) > toleranceSeconds) return false; // an old (replayed) delivery
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  const expected = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return signatures.some((s) => constantTimeEqual(s, expected));
}

function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

const stripeEventSchema = z.object({
  id: z.string().regex(/^evt_[A-Za-z0-9]{1,250}$/),
  type: z.string().max(100),
  created: z.number().int(),
  data: z.object({ object: z.record(z.string(), z.unknown()) }),
});

export type WebhookOutcome =
  | { status: "applied"; orgId: string; plan: Plan }
  | { status: "duplicate" | "stale" | "unknown_company" | "ignored"; orgId?: string };

export type WebhookDeps = {
  /** The narrow lookup (db.ts billingCompanyFor): our stored checkout record -> company, or null. */
  lookup: (ref: string) => Promise<string | null>;
  /** forTenant on the SHARED database for that company (row-level security applies). */
  withCompany: <T>(orgId: string, fn: (db: Queryable) => Promise<T>) => Promise<T>;
  prices: Prices | null;
};

const SESSION_ID = /^cs_(test|live)_[A-Za-z0-9]{1,250}$/;
const SUBSCRIPTION_ID = /^sub_[A-Za-z0-9]{1,250}$/;
const CUSTOMER_ID = /^cus_[A-Za-z0-9]{1,250}$/;
const str = (v: unknown, re: RegExp) => (typeof v === "string" && re.test(v) ? v : null);

/** Which plan a Stripe price is, by OUR configured price ids (never by metadata or names). */
function planForPrice(prices: Prices | null, price: string | null): "pro" | "team" | null {
  if (!prices || !price) return null;
  return price === prices.pro ? "pro" : price === prices.team ? "team" : null;
}

/**
 * Applies ONE verified Stripe event. Rules (step 20, prompt 3):
 *   - the company comes from our checkout_sessions record (by session id, later
 *     by subscription id), never from metadata or client_reference_id;
 *   - each event id is processed once (stripe_events);
 *   - an event older than the last one applied for that company is ignored.
 * Everything for one event is ONE transaction, so a crash leaves no half-change.
 */
export async function applyStripeEvent(raw: unknown, deps: WebhookDeps): Promise<WebhookOutcome> {
  const parsed = stripeEventSchema.safeParse(raw);
  if (!parsed.success) return { status: "ignored" };
  const event = parsed.data;
  const o = event.data.object;

  let ref: string | null = null;
  let change: ((current: Plan) => Plan) | null = null;
  let subscription: string | null = null;
  let customer: string | null = null;
  let sessionId: string | null = null;

  if (event.type === "checkout.session.completed") {
    sessionId = str(o.id, SESSION_ID);
    // Only a finished subscription checkout changes the plan.
    if (!sessionId || o.mode !== "subscription" || o.status !== "complete") return { status: "ignored" };
    ref = sessionId;
    subscription = str(o.subscription, SUBSCRIPTION_ID);
    customer = str(o.customer, CUSTOMER_ID);
  } else if (event.type === "customer.subscription.updated" || event.type === "customer.subscription.deleted") {
    ref = str(o.id, SUBSCRIPTION_ID);
    if (!ref) return { status: "ignored" };
    const status = typeof o.status === "string" ? o.status : "";
    if (event.type === "customer.subscription.deleted" || ["canceled", "unpaid", "incomplete_expired"].includes(status)) {
      change = () => "free";
    } else if (status === "active" || status === "trialing") {
      const items = (o.items as { data?: { price?: { id?: unknown } }[] } | undefined)?.data ?? [];
      const plan = planForPrice(deps.prices, str(items[0]?.price?.id, /^price_[A-Za-z0-9]{1,250}$/));
      if (!plan) return { status: "ignored" };
      change = () => plan;
    } else {
      return { status: "ignored" }; // past_due, incomplete...: Stripe is still retrying; keep the plan
    }
  } else {
    return { status: "ignored" };
  }

  const orgId = await deps.lookup(ref);
  if (!orgId) return { status: "unknown_company" };

  return deps.withCompany(orgId, async (db) => {
    // 1. Once per event id. A second delivery finds the row and changes nothing.
    const inserted = await db.query("INSERT INTO stripe_events (org_id, event_id, type, created) VALUES ($1, $2, $3, $4) ON CONFLICT (event_id) DO NOTHING", [
      orgId,
      event.id,
      event.type,
      event.created,
    ]);
    if ((inserted.rowCount ?? 0) === 0) return { status: "duplicate" as const, orgId };

    // 2. The company's current plan, locked for this transaction.
    await db.query("INSERT INTO company_plans (org_id) VALUES ($1) ON CONFLICT (org_id) DO NOTHING", [orgId]);
    const row = (await db.query("SELECT plan, last_event_created FROM company_plans WHERE org_id = $1 FOR UPDATE", [orgId])).rows[0] as { plan: Plan; last_event_created: string | number };
    if (event.created < Number(row.last_event_created)) return { status: "stale" as const, orgId };

    let next: Plan;
    if (sessionId) {
      // The plan is the one WE recorded for this session, for this company.
      const s = (await db.query("SELECT plan FROM checkout_sessions WHERE org_id = $1 AND session_id = $2", [orgId, sessionId])).rows[0] as { plan: "pro" | "team" } | undefined;
      if (!s) return { status: "unknown_company" as const };
      next = s.plan;
      if (subscription) await db.query("UPDATE checkout_sessions SET subscription_id = $3 WHERE org_id = $1 AND session_id = $2", [orgId, sessionId, subscription]);
    } else {
      next = change!(row.plan);
    }
    const down = PLANS[next].rank < PLANS[row.plan].rank;
    await db.query(
      `UPDATE company_plans
          SET plan = $2, last_event_created = $3, updated_at = now(),
              stripe_subscription_id = CASE WHEN $2 = 'free' THEN NULL ELSE coalesce($4, stripe_subscription_id) END,
              stripe_customer_id = coalesce($5, stripe_customer_id),
              downgraded_at = CASE WHEN $6 THEN now() ELSE downgraded_at END
        WHERE org_id = $1`,
      [orgId, next, event.created, subscription, customer, down],
    );
    return { status: "applied" as const, orgId, plan: next };
  });
}

// ---------------------------------------------------------------- authority at run time (queued imports and reports)

/**
 * Background work started BEFORE the company's plan went down (a cancellation
 * or a downgrade) stops at its next run-time check, instead of finishing on a
 * plan the company no longer has. Runs on the SHARED database for the company.
 * Returns the reason to record, or null when the work may go on.
 */
export async function planStoppedSince(db: Queryable, orgId: string, startedAt: Date): Promise<string | null> {
  const row = (await db.query("SELECT plan, downgraded_at FROM company_plans WHERE org_id = $1", [assertSafeId("orgId", orgId)])).rows[0] as
    | { plan: Plan; downgraded_at: Date | null }
    | undefined;
  if (!row?.downgraded_at || new Date(row.downgraded_at).getTime() <= startedAt.getTime()) return null;
  return `The company's plan changed to ${PLANS[row.plan].title} (a cancellation or downgrade) after this work started, so it was stopped. Start it again if the new plan allows it.`;
}

/** When an import of this company started (its own database), or null if there is no such import. */
export async function importStartedAt(db: Queryable, orgId: string, importId: string): Promise<Date | null> {
  const row = (await db.query("SELECT created_at FROM imports WHERE org_id = $1 AND import_id = $2", [assertSafeId("orgId", orgId), importId])).rows[0] as { created_at: Date } | undefined;
  return row ? new Date(row.created_at) : null;
}

/** When a report of this company was requested (its own database), or null if there is no such report. */
export async function reportStartedAt(db: Queryable, orgId: string, reportId: string): Promise<Date | null> {
  const row = (await db.query("SELECT created_at FROM sales_reports WHERE org_id = $1 AND report_id = $2", [assertSafeId("orgId", orgId), reportId])).rows[0] as { created_at: Date } | undefined;
  return row ? new Date(row.created_at) : null;
}