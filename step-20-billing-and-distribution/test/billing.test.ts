// STEP 20: BILLING CAN'T BE TRICKED (prompt 5). These must all pass.
//
//   1. a member who is not an owner or admin tries to upgrade: refused;
//   2. a webhook for a Checkout session recorded against company A cannot
//      change company B's plan, even when its metadata names B;
//   3. the same Stripe event delivered twice changes the plan once;
//   4. an older event arriving after a newer one does not undo it;
//   5. twenty tool calls at once cannot go past the usage limit (the
//      company's Durable Object counts them one at a time);
//   6. a cancellation while an import or a report is queued stops the work at
//      its next run-time check instead of finishing on the old plan.
// Plus the plain parts: the signature check, the unit costs, the checkout
// rules, the limit message, and the listing setting.
//
// Stripe itself is never called: webhooks are signed here with the test-only
// secret from vitest.config.ts and posted to the Worker's real /stripe/webhook.
import { env, exports as workerExports } from "cloudflare:workers";
import { createExecutionContext, createMessageBatch, getQueueResult, introspectWorkflowInstance } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import worker from "../src/index";
import { forTenant } from "../src/db";
import {
  limitReachedText,
  monthKey,
  PLANS,
  startCheckout,
  unitsFor,
  verifyStripeSignature,
  type StripeApi,
  type UsageApi,
} from "../src/billing";
import { buildImportMessages, newImportId, parseOrdersCsv, startImport } from "../src/imports";
import { newReportId, recordReport, type ReportParams } from "../src/reports";
import { envelopeOf, tenantObjectName } from "../src/tenant";
import { BASE, callTool, newUser, newUserWithSales, tokenFor, withDb, type TestUser } from "./helpers";

const SECRET = (env as unknown as { STRIPE_WEBHOOK_SECRET: string }).STRIPE_WEBHOOK_SECRET;
const PRICE_PRO = (env as unknown as { STRIPE_PRICE_PRO: string }).STRIPE_PRICE_PRO;
const PRICE_TEAM = (env as unknown as { STRIPE_PRICE_TEAM: string }).STRIPE_PRICE_TEAM;
const routeOf = (u: TestUser) => ({ orgId: u.orgId, tier: "shared" as const, databaseBinding: null });
const envelopeFor = (u: TestUser) => envelopeOf({ orgId: u.orgId, userId: u.id, requestId: crypto.randomUUID().replace(/-/g, "") });
const rand = () => crypto.randomUUID().replace(/-/g, "").slice(0, 20);

/** Signs a body the way Stripe does: HMAC-SHA256 of "<t>.<body>", header "t=<t>,v1=<hex>". */
async function sign(body: string, secret = SECRET, t = Math.floor(Date.now() / 1000)): Promise<string> {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${body}`)));
  return `t=${t},v1=${[...mac].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** Posts one event to the Worker's real webhook route. */
async function deliverEvent(event: Record<string, unknown>, signature?: string): Promise<number> {
  const body = JSON.stringify(event);
  const response = await workerExports.default.fetch(`${BASE}/stripe/webhook`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Stripe-Signature": signature ?? (await sign(body)) },
    body,
  });
  await response.text();
  return response.status;
}

const completed = (session: string, sub: string, created: number, metadata: Record<string, string> = {}, reference?: string) => ({
  id: `evt_${rand()}`,
  type: "checkout.session.completed",
  created,
  data: { object: { id: session, object: "checkout.session", mode: "subscription", status: "complete", subscription: sub, customer: `cus_${rand()}`, metadata, client_reference_id: reference ?? null } },
});
const subscription = (type: "customer.subscription.updated" | "customer.subscription.deleted", sub: string, created: number, status: string, price = PRICE_PRO, metadata: Record<string, string> = {}) => ({
  id: `evt_${rand()}`,
  type,
  created,
  data: { object: { id: sub, object: "subscription", status, metadata, items: { data: [{ price: { id: price } }] } } },
});

/** Records a Checkout session against the company, exactly as startCheckout does (owner connection: setup only). */
async function recordSession(orgId: string, plan: "pro" | "team" = "pro"): Promise<string> {
  const session = `cs_test_${rand()}`;
  await withDb((db) => db.query("INSERT INTO checkout_sessions (org_id, session_id, plan, created_by) VALUES ($1, $2, $3, 'test')", [orgId, session, plan]));
  return session;
}

const planOf = async (orgId: string) =>
  withDb(async (db) => (await db.query("SELECT plan, last_event_created, downgraded_at FROM company_plans WHERE org_id = $1", [orgId])).rows[0] as { plan: string; last_event_created: string; downgraded_at: Date | null } | undefined);

/** A company on Pro, through a real (signed) checkout.session.completed. Returns its subscription id. */
async function onPro(u: TestUser, created = Math.floor(Date.now() / 1000) - 1000): Promise<string> {
  const session = await recordSession(u.orgId, "pro");
  const sub = `sub_${rand()}`;
  expect(await deliverEvent(completed(session, sub, created))).toBe(200);
  expect((await planOf(u.orgId))?.plan).toBe("pro");
  return sub;
}

/** A second person in `u`'s company with the given role. */
async function colleagueOf(u: TestUser, role: "admin" | "member", label: string): Promise<TestUser> {
  const other = await newUser(label);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), u.orgId, other.id, role, new Date().toISOString())
    .run();
  return { ...other, orgId: u.orgId, token: await tokenFor(other.id, u.orgId) };
}

const usageOf = (orgId: string) => workerExports.CompanyUsage.getByName(tenantObjectName({ orgId }, "company")) as unknown as UsageApi;

describe("plain parts (no database)", () => {
  it("the signature check accepts Stripe's format and refuses a wrong secret, a changed body and an old timestamp", async () => {
    const body = '{"id":"evt_1"}';
    const now = Math.floor(Date.now() / 1000);
    expect(await verifyStripeSignature(body, await sign(body, "whsec_x", now), "whsec_x", now)).toBe(true);
    expect(await verifyStripeSignature(body, await sign(body, "whsec_other", now), "whsec_x", now)).toBe(false);
    expect(await verifyStripeSignature(body + " ", await sign(body, "whsec_x", now), "whsec_x", now)).toBe(false);
    expect(await verifyStripeSignature(body, await sign(body, "whsec_x", now - 3600), "whsec_x", now)).toBe(false);
    expect(await verifyStripeSignature(body, null, "whsec_x", now)).toBe(false);
  });

  it("units: 1 per call, 0 for get_my_plan, 50 per report year, 1 per 50 import rows plus the call", () => {
    expect(unitsFor("list_orders", {})).toBe(1);
    expect(unitsFor("get_my_plan", {})).toBe(0);
    expect(unitsFor("upgrade_plan", { plan: "pro" })).toBe(0); // at the limit, the way out stays open
    expect(unitsFor("start_sales_report", { year: 2026 })).toBe(50);
    expect(unitsFor("start_sales_report", { year: 2026, years: 3 })).toBe(150);
    expect(unitsFor("start_sales_report", { years: 99 })).toBe(150); // never more than the schema allows
    const csv = ["order_date,customer_id,product_id,quantity", ...Array.from({ length: 120 }, () => "2026-10-01,1,1,1")].join("\n");
    expect(unitsFor("bulk_import_orders", { csv })).toBe(1 + 3);
  });

  it("the limit message is recoverable, says nothing ran, and carries the upgrade link", () => {
    const d = { allowed: false, used: 300, limit: 300, month: monthKey(Date.now()) };
    const text = limitReachedText("list_orders", d, "free", "https://x.example/billing/upgrade", 1);
    expect(text).toMatch(/was not run/);
    expect(text).toMatch(/Nothing was changed/);
    expect(text).toContain("https://x.example/billing/upgrade");
    expect(limitReachedText("list_orders", d, "free", null, 1)).not.toMatch(/https?:/);
  });

  it("startCheckout records the session for the SIGNED-IN company before returning the link", async () => {
    const inserted: unknown[][] = [];
    const fakeDb = {
      query: async (sql: string, params: unknown[] = []) => {
        if (sql.startsWith("INSERT INTO checkout_sessions")) inserted.push(params);
        return { rows: [], rowCount: 1 };
      },
    };
    const stripe: StripeApi = { createCheckoutSession: async () => ({ id: "cs_test_abc123", url: "https://checkout.stripe.com/c/pay/cs_test_abc123" }) };
    const deps = { stripe, prices: { pro: "price_p", team: "price_t" }, baseUrl: "https://x.example", withBilling: async <T>(fn: (db: never) => Promise<T>) => fn(fakeDb as never) };
    const r = await startCheckout(deps, { orgId: "org_A", userId: "user_1", isAdmin: true }, "team");
    expect(r).toEqual({ session_id: "cs_test_abc123", url: "https://checkout.stripe.com/c/pay/cs_test_abc123", plan: "team" });
    expect(inserted).toEqual([["org_A", "cs_test_abc123", "team", "user_1"]]);
    // A link that is not Stripe's Checkout page is never handed to the user.
    const evil: StripeApi = { createCheckoutSession: async () => ({ id: "cs_test_abc123", url: "https://evil.example/pay" }) };
    await expect(startCheckout({ ...deps, stripe: evil }, { orgId: "org_A", userId: "user_1", isAdmin: true }, "pro")).rejects.toThrow(/unexpected/);
  });
});

describe("attack 1: only an owner or admin can upgrade", () => {
  it("a member is refused by upgrade_plan, the server never reaches Stripe, and no session is recorded", async () => {
    const boss = await newUser("bill-boss");
    const member = await colleagueOf(boss, "member", "bill-member");
    const r = (await callTool(member, "upgrade_plan", { plan: "pro" })).result!;
    expect(r.isError).toBe(true);
    expect(r.content![0]!.text).toMatch(/Not allowed \(403\).*owner or admin/);
    const rows = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM checkout_sessions WHERE org_id = $1", [boss.orgId])).rows[0].n);
    expect(rows).toBe(0);
  });

  it("the plain function refuses a non-admin before calling Stripe", async () => {
    let called = false;
    const stripe: StripeApi = { createCheckoutSession: async () => ((called = true), { id: "cs_test_x", url: "https://checkout.stripe.com/x" }) };
    await expect(
      startCheckout({ stripe, prices: { pro: "price_p", team: "price_t" }, baseUrl: "https://x.example", withBilling: async () => { throw new Error("no db"); } }, { orgId: "org_A", userId: "u", isAdmin: false }, "pro"),
    ).rejects.toThrow(/Not allowed \(403\)/);
    expect(called).toBe(false);
  });

  it("the upgrade page needs a browser sign-in (no session: sent to sign in, no checkout)", async () => {
    const response = await workerExports.default.fetch(`${BASE}/billing/upgrade?plan=pro`, { redirect: "manual" });
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toMatch(/\/sign-in$/);
  });
});

describe("attack 2: the company comes from OUR stored record, never from the event", () => {
  it("a webhook for A's session that names B in metadata and client_reference_id changes only A", async () => {
    const a = await newUser("bill-a");
    const b = await newUser("bill-b");
    const session = await recordSession(a.orgId, "pro");
    const event = completed(session, `sub_${rand()}`, Math.floor(Date.now() / 1000), { org_id: b.orgId, orgId: b.orgId }, b.orgId);
    expect(await deliverEvent(event)).toBe(200);
    expect((await planOf(a.orgId))?.plan).toBe("pro");
    expect(await planOf(b.orgId)).toBeUndefined(); // B: still no row, still Free
    const bEvents = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM stripe_events WHERE org_id = $1", [b.orgId])).rows[0].n);
    expect(bEvents).toBe(0);
  });

  it("a subscription event naming B in metadata changes the company that OWNS the subscription", async () => {
    const a = await newUser("bill-a2");
    const b = await newUser("bill-b2");
    const sub = await onPro(a);
    expect(await deliverEvent(subscription("customer.subscription.deleted", sub, Math.floor(Date.now() / 1000), "canceled", PRICE_PRO, { org_id: b.orgId }))).toBe(200);
    expect((await planOf(a.orgId))?.plan).toBe("free");
    expect(await planOf(b.orgId)).toBeUndefined();
  });

  it("an unknown session id changes nothing; a bad signature is refused with 400 and changes nothing", async () => {
    const a = await newUser("bill-unknown");
    expect(await deliverEvent(completed(`cs_test_${rand()}`, `sub_${rand()}`, Math.floor(Date.now() / 1000), { org_id: a.orgId }))).toBe(200);
    expect(await planOf(a.orgId)).toBeUndefined();
    const session = await recordSession(a.orgId, "team");
    const event = completed(session, `sub_${rand()}`, Math.floor(Date.now() / 1000));
    expect(await deliverEvent(event, await sign(JSON.stringify(event), "whsec_wrong_secret"))).toBe(400);
    expect(await planOf(a.orgId)).toBeUndefined();
  });
});

describe("attacks 3 and 4: each event once, and never backwards in time", () => {
  it("the same event delivered twice is applied once", async () => {
    const u = await newUser("bill-dup");
    const now = Math.floor(Date.now() / 1000);
    const sub = await onPro(u, now - 100);
    // Move to Team with a newer event, then Stripe redelivers the OLD Pro event:
    const toTeam = subscription("customer.subscription.updated", sub, now - 50, "active", PRICE_TEAM);
    expect(await deliverEvent(toTeam)).toBe(200);
    expect(await deliverEvent(toTeam)).toBe(200); // the same event again
    expect((await planOf(u.orgId))?.plan).toBe("team");
    const n = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM stripe_events WHERE event_id = $1", [toTeam.id])).rows[0].n);
    expect(n).toBe(1);
  });

  it("an older event arriving after a newer one does not undo it", async () => {
    const u = await newUser("bill-order");
    const now = Math.floor(Date.now() / 1000);
    const sub = await onPro(u, now - 300);
    const newer = subscription("customer.subscription.deleted", sub, now - 10, "canceled");
    const older = subscription("customer.subscription.updated", sub, now - 100, "active", PRICE_TEAM);
    expect(await deliverEvent(newer)).toBe(200);
    expect(await deliverEvent(older)).toBe(200); // late, out of order
    const plan = await planOf(u.orgId);
    expect(plan?.plan).toBe("free");
    expect(Number(plan?.last_event_created)).toBe(now - 10);
  });
});

describe("attack 5: twenty calls at once cannot pass the limit", () => {
  it("with 10 units left on Free, exactly 10 of 20 concurrent calls run and 10 are refused with an upgrade link", async () => {
    const u = await newUser("bill-burst");
    const month = monthKey(Date.now());
    const limit = PLANS.free.monthlyUnits;
    expect((await usageOf(u.orgId).takeUnits(month, limit - 10, limit)).allowed).toBe(true);
    const results = await Promise.all(Array.from({ length: 20 }, () => callTool(u, "get_company_settings", {}).then((r) => r.result!)));
    const refused = results.filter((r) => r.isError && /was not run/.test(r.content![0]!.text));
    const ran = results.filter((r) => !r.isError);
    expect(ran).toHaveLength(10);
    expect(refused).toHaveLength(10);
    expect(refused[0]!.content![0]!.text).toContain("/billing/upgrade");
    expect(await usageOf(u.orgId).readUsage(month)).toBe(limit);
    // At the limit the way out stays open: upgrade_plan is not refused by the plan check
    // (here it stops later, at "no Stripe key", because tests never reach Stripe).
    const up = (await callTool(u, "upgrade_plan", { plan: "pro" })).result!;
    expect(up.content![0]!.text).not.toMatch(/was not run: your company/);
    // get_my_plan is free: it still answers at the limit.
    const plan = (await callTool(u, "get_my_plan", {})).result!;
    expect(plan.isError).toBeFalsy();
    expect(plan.structuredContent).toMatchObject({ plan: "free", units_used: limit, units_left: 0 });
  }, 180_000);

  it("one company at its limit does not limit another company", async () => {
    const a = await newUser("bill-full");
    const b = await newUser("bill-free");
    const month = monthKey(Date.now());
    await usageOf(a.orgId).takeUnits(month, PLANS.free.monthlyUnits, PLANS.free.monthlyUnits);
    expect((await callTool(a, "get_company_settings", {})).result!.isError).toBe(true);
    expect((await callTool(b, "get_company_settings", {})).result!.isError).toBeFalsy();
  });
});

describe("a large share of the plan is confirmed by a person first", () => {
  it("on Free, a one-year report (50 of 300 units) asks first and says how much of the month it uses; nothing is counted until it runs", async () => {
    const u = await newUserWithSales("bill-share");
    const month = monthKey(Date.now());
    const first = (await callTool(u, "start_sales_report", { year: 2026 }, { confirm: false })).result!;
    expect(first.content![0]!.text).toMatch(/Confirmation needed, nothing was changed yet/);
    expect(first.content![0]!.text).toMatch(/50 of your company's 300 monthly units on the Free plan \(17% of the month\)/);
    expect(await usageOf(u.orgId).readUsage(month)).toBe(0); // a question costs nothing
    const done = (await callTool(u, "start_sales_report", { year: 2026 })).result!; // callTool types the word
    expect(done.structuredContent).toMatchObject({ status: "running", year: 2026 });
    expect(await usageOf(u.orgId).readUsage(month)).toBe(50);
  }, 180_000);

  it("on Pro the same report (50 of 3,000 units) starts without asking", async () => {
    const u = await newUserWithSales("bill-share-pro");
    await onPro(u);
    const r = (await callTool(u, "start_sales_report", { year: 2026 }, { confirm: false })).result!;
    expect(r.isError).toBeFalsy();
    expect(r.structuredContent).toMatchObject({ status: "running", year: 2026 });
  }, 180_000);
});
describe("attack 6: a cancellation stops queued work at its next run-time check", () => {
  it("an import queued before the cancellation writes nothing and is refused with the plan reason", async () => {
    const u = await newUserWithSales("bill-import");
    const sub = await onPro(u);
    const rows = parseOrdersCsv(["order_date,customer_id,product_id,quantity", "2026-10-01,1,1,1", "2026-10-02,1,2,2"].join("\n"));
    const envelope = envelopeFor(u);
    const importId = newImportId();
    const messages = buildImportMessages(envelope, importId, rows);
    await forTenant(routeOf(u), (db) => startImport(db, envelope, importId, rows.length, messages.length));
    const before = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [u.orgId])).rows[0].n);

    // The company cancels while the batch waits in the queue.
    await new Promise((r) => setTimeout(r, 1100)); // downgraded_at must be later than the import's start
    expect(await deliverEvent(subscription("customer.subscription.deleted", sub, Math.floor(Date.now() / 1000), "canceled"))).toBe(200);
    expect((await planOf(u.orgId))?.downgraded_at).not.toBeNull();

    const batch = createMessageBatch("learn-mcp-step-20-order-imports", messages.map((body) => ({ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body })));
    const ctx = createExecutionContext();
    await worker.queue!(batch as MessageBatch<unknown>, env, ctx);
    expect(getQueueResult(batch, ctx)).toBeDefined();

    const after = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM orders WHERE org_id = $1", [u.orgId])).rows[0].n);
    expect(after).toBe(before);
    const row = await withDb(async (db) => (await db.query("SELECT status, refused_reason FROM imports WHERE org_id = $1 AND import_id = $2", [u.orgId, importId])).rows[0]);
    expect(row.status).toBe("refused");
    expect(row.refused_reason).toMatch(/plan changed to Free/);
  }, 180_000);

  it("a report requested before the cancellation is refused at its save step, never saved", async () => {
    const u = await newUserWithSales("bill-report");
    const sub = await onPro(u);
    const envelope = envelopeFor(u);
    const id = newReportId();
    await forTenant(routeOf(u), (db) => recordReport(db, envelope, id, 2026));
    const params: ReportParams = { kind: "sales-report", v: 1, envelope, report_id: id, year: 2026 };

    await new Promise((r) => setTimeout(r, 1100));
    expect(await deliverEvent(subscription("customer.subscription.deleted", sub, Math.floor(Date.now() / 1000), "canceled"))).toBe(200);

    await using instance = await introspectWorkflowInstance(env.SALES_REPORT, id);
    await env.SALES_REPORT.create({ id, params });
    await instance.waitForStatus("complete");
    const row = await withDb(async (db) => (await db.query("SELECT status, summary, stop_reason FROM sales_reports WHERE org_id = $1 AND report_id = $2", [u.orgId, id])).rows[0]);
    expect(row.status).toBe("refused");
    expect(row.summary).toBeNull();
    expect(row.stop_reason).toMatch(/plan changed to Free/);
  }, 240_000);

  it("work started AFTER a downgrade is not stopped by it (only older work is)", async () => {
    const u = await newUserWithSales("bill-after");
    const sub = await onPro(u);
    expect(await deliverEvent(subscription("customer.subscription.deleted", sub, Math.floor(Date.now() / 1000), "canceled"))).toBe(200);
    await new Promise((r) => setTimeout(r, 1100));
    const rows = parseOrdersCsv(["order_date,customer_id,product_id,quantity", "2026-10-01,1,1,1"].join("\n"));
    const envelope = envelopeFor(u);
    const importId = newImportId();
    const messages = buildImportMessages(envelope, importId, rows);
    await forTenant(routeOf(u), (db) => startImport(db, envelope, importId, rows.length, messages.length));
    const batch = createMessageBatch("learn-mcp-step-20-order-imports", messages.map((body) => ({ id: crypto.randomUUID(), timestamp: new Date(), attempts: 1, body })));
    const ctx = createExecutionContext();
    await worker.queue!(batch as MessageBatch<unknown>, env, ctx);
    getQueueResult(batch, ctx);
    const row = await withDb(async (db) => (await db.query("SELECT status FROM imports WHERE org_id = $1 AND import_id = $2", [u.orgId, importId])).rows[0]);
    expect(row.status).toBe("finished");
  }, 180_000);
});
