// STEP 11: the UserState Durable Object. One object per signed-in user, named
// org:<orgId>:user:<userId> from the verified token; a draft order built over
// several calls; an exact per-user write rate limit; an alarm that clears a
// stale draft. Every test uses its OWN new user, so no two tests share an
// object (they would share its draft and its rate limit).
import { env } from "cloudflare:workers";
import { runDurableObjectAlarm, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { createOrder } from "../src/orders";
import { tenantObjectName } from "../src/tenant";
import {
  DRAFT_TTL_MS,
  RATE_LIMIT,
  RATE_WINDOW_MS,
  changeDraft,
  expireDraft,
  finishSubmit,
  readDraft,
  reserveSubmit,
  takeWriteSlot,
  type Draft,
  type StateStorage,
  type UserStateApi,
} from "../src/user-state";
import type { UserState } from "../src/user-state-do";
import { callTool, newUser, newUserWithSales, tokenFor, withDb, type TestUser } from "./helpers";

const tool = async (u: TestUser, name: string, args: Record<string, unknown> = {}) => (await callTool(u, name, args)).result!;
const ns = () => (env as unknown as { USER_STATE: DurableObjectNamespace<UserState> }).USER_STATE;
/** The object the SERVER would use for this user in this company. */
const stubOf = (u: { id: string; orgId: string }) => ns().getByName(tenantObjectName({ orgId: u.orgId, userId: u.id }));
const api = (u: { id: string; orgId: string }) => stubOf(u) as unknown as UserStateApi;
const countOrders = (orgId: string) =>
  withDb(async (db) => Number((await db.query("SELECT count(*) AS n FROM orders WHERE org_id = $1", [orgId])).rows[0].n));
const tenantOf = (u: TestUser) => ({ orgId: u.orgId, tier: "shared" as const, databaseBinding: null });

/** Puts `user` into another company as well (what an accepted invitation does). */
async function alsoMemberOf(user: TestUser, orgId: string): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), orgId, user.id, new Date().toISOString())
    .run();
  return { ...user, orgId, token: await tokenFor(user.id, orgId) };
}

/** An in-memory stand-in for Durable Object storage, for the plain-TypeScript unit tests. */
function memoryStorage(): StateStorage & { alarm: number | null; data: Map<string, unknown> } {
  const data = new Map<string, unknown>();
  return {
    data,
    alarm: null,
    async get<T>(key: string) {
      return structuredClone(data.get(key)) as T | undefined;
    },
    async put<T>(key: string, value: T) {
      data.set(key, structuredClone(value));
    },
    async delete(key: string) {
      return data.delete(key);
    },
    async setAlarm(time: number) {
      this.alarm = time;
    },
  };
}

describe("naming: one object per user per company, from the verified token only", () => {
  it("builds the name from company and user, and refuses ids that could break out of their slot", () => {
    expect(tenantObjectName({ orgId: "orgA", userId: "u1" })).toBe("org:orgA:user:u1");
    expect(tenantObjectName({ orgId: "orgB", userId: "u1" })).not.toBe(tenantObjectName({ orgId: "orgA", userId: "u1" }));
    expect(() => tenantObjectName({ orgId: "orgA:user:x", userId: "u1" })).toThrow();
    expect(() => tenantObjectName({ orgId: "orgA", userId: "u1:evil" })).toThrow();
  });

  it("the same user id in two companies gets two different objects that never share a draft", async () => {
    const inA = await newUserWithSales("two-companies");
    const other = await newUser("other-company-owner");
    const inB = await alsoMemberOf(inA, other.orgId); // SAME user id, company B
    expect(inB.id).toBe(inA.id);
    expect(ns().idFromName(tenantObjectName({ orgId: inA.orgId, userId: inA.id })).equals(ns().idFromName(tenantObjectName({ orgId: inB.orgId, userId: inB.id })))).toBe(false);

    const added = await tool(inA, "add_to_draft", { customer_id: 1, items: [{ product_id: 1, quantity: 2 }] });
    expect(added.isError, added.content?.[0]?.text).toBeUndefined();
    // In company B the same person has an empty draft, and A's draft is untouched.
    expect((await tool(inB, "view_draft")).structuredContent.empty).toBe(true);
    expect((await api(inB).getDraft())).toBeNull();
    expect((await api(inA).getDraft())?.items).toEqual([{ product_id: 1, quantity: 2 }]);
    // Clearing in B does not clear A's.
    expect((await tool(inB, "clear_draft")).structuredContent.cleared).toBe(false);
    expect((await tool(inA, "view_draft")).structuredContent.empty).toBe(false);
  });

  it("a company or user id in the tool input is refused (step 16): the draft is always the caller's own", async () => {
    const victim = await newUserWithSales("victim");
    const attacker = await newUserWithSales("attacker");
    await tool(victim, "add_to_draft", { customer_id: 1, items: [{ product_id: 3, quantity: 4 }] });
    for (const extra of [{ orgId: victim.orgId }, { org_id: victim.orgId }, { userId: victim.id }, { user_id: victim.id }]) {
      const r = await tool(attacker, "view_draft", extra);
      expect(r.isError).toBe(true);
      expect(r.content![0]!.text).toMatch(/no tool accepts a company or user/);
      expect(JSON.stringify(r)).not.toContain("product_id");
    }
    await tool(attacker, "clear_draft", { org_id: victim.orgId, user_id: victim.id });
    expect((await api(victim).getDraft())?.items).toEqual([{ product_id: 3, quantity: 4 }]);
  });
});

describe("draft order over several calls", () => {
  it("adds, merges, removes, shows names and prices, then submits ONE order and empties the draft", async () => {
    const u = await newUserWithSales("drafter");
    const before = await countOrders(u.orgId);

    expect((await tool(u, "view_draft")).structuredContent.empty).toBe(true);
    await tool(u, "add_to_draft", { items: [{ product_id: 1, quantity: 2 }] });
    await tool(u, "add_to_draft", { customer_id: 1, items: [{ product_id: 1, quantity: 3 }, { product_id: 2, quantity: 1 }, { product_id: 2, quantity: 1 }] });
    await tool(u, "add_to_draft", { items: [{ product_id: 4, quantity: 1 }] });
    const view = (await tool(u, "add_to_draft", { remove_product_ids: [4] })).structuredContent;
    expect(view.customer.name).toBeTruthy();
    expect(view.lines.map((l: { product_id: number; quantity: number }) => [l.product_id, l.quantity])).toEqual([
      [1, 5],
      [2, 2],
    ]);
    expect(view.lines.every((l: { product: string | null; unit_price: number | null }) => l.product && l.unit_price)).toBe(true);
    expect(view.problems).toEqual([]);
    expect(Date.parse(view.expires_at) - Date.parse(view.last_changed)).toBe(DRAFT_TTL_MS);
    expect(await countOrders(u.orgId)).toBe(before); // nothing saved yet

    const r = await tool(u, "submit_draft");
    expect(r.isError, r.content?.[0]?.text).toBeUndefined();
    expect(r.structuredContent.already_submitted).toBe(false);
    expect(r.structuredContent.order.order_id).toMatch(/^SO-D[A-Z0-9]{9}$/);
    expect(r.structuredContent.order.lines.map((l: { product_id: number; quantity: number }) => [l.product_id, l.quantity]).sort()).toEqual([
      [1, 5],
      [2, 2],
    ]);
    expect(await countOrders(u.orgId)).toBe(before + 1);
    expect((await tool(u, "view_draft")).structuredContent.empty).toBe(true);
    // The saved order is a normal order of the company.
    const got = await tool(u, "get_order", { order_id: r.structuredContent.order.order_id });
    expect(got.structuredContent.total).toBe(r.structuredContent.order.total);
  });

  it("refuses to submit an empty draft, a draft without a customer, or one with an unknown product, and keeps the draft", async () => {
    const u = await newUserWithSales("incomplete");
    const empty = await tool(u, "submit_draft");
    expect(empty.isError).toBe(true);
    expect(empty.content![0]!.text).toContain("empty");

    await tool(u, "add_to_draft", { items: [{ product_id: 1, quantity: 1 }] });
    const noCustomer = await tool(u, "submit_draft");
    expect(noCustomer.isError).toBe(true);
    expect(noCustomer.content![0]!.text).toContain("customer");

    const before = await countOrders(u.orgId);
    const shown = (await tool(u, "add_to_draft", { customer_id: 1, items: [{ product_id: 999_999, quantity: 1 }] })).structuredContent;
    expect(shown.problems.join(" ")).toContain("999999 was not found");
    const bad = await tool(u, "submit_draft");
    expect(bad.isError).toBe(true);
    expect(bad.content![0]!.text).toContain("not found");
    expect(await countOrders(u.orgId)).toBe(before); // all or nothing
    expect((await api(u).getDraft())?.items).toHaveLength(2); // the draft is kept to fix
  });

  it("refuses input that breaks the limits, and changes nothing", async () => {
    const u = await newUserWithSales("limits");
    expect((await tool(u, "add_to_draft", {})).isError).toBe(true); // needs at least one field
    expect((await tool(u, "add_to_draft", { items: [{ product_id: 1, quantity: 0 }] })).isError).toBe(true);
    await tool(u, "add_to_draft", { items: [{ product_id: 1, quantity: 9_000 }] });
    const over = await tool(u, "add_to_draft", { items: [{ product_id: 1, quantity: 2_000 }] });
    expect(over.isError).toBe(true);
    expect((await api(u).getDraft())?.items).toEqual([{ product_id: 1, quantity: 9_000 }]);
  });

  it("clear_draft empties the draft and leaves saved orders alone", async () => {
    const u = await newUserWithSales("clearer");
    const before = await countOrders(u.orgId);
    await tool(u, "add_to_draft", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    expect((await tool(u, "clear_draft")).structuredContent.cleared).toBe(true);
    expect((await tool(u, "view_draft")).structuredContent.empty).toBe(true);
    expect(await countOrders(u.orgId)).toBe(before);
  });
});

describe("submit_draft is idempotent", () => {
  it("a retry after the order was saved but the draft was not cleared returns the same order, and creates no second one", async () => {
    const u = await newUserWithSales("retry");
    await tool(u, "add_to_draft", { customer_id: 2, items: [{ product_id: 3, quantity: 2 }] });
    // Simulate a first attempt that saved the order in Neon, then failed
    // before it could clear the draft (for example a dropped connection).
    const reserved = await api(u).reserveSubmit();
    if (!reserved.ok) throw new Error(reserved.error);
    await forTenant(tenantOf(u), (db) => createOrder(db, u.orgId, { customer_id: 2, items: reserved.draft.items }, new Date(), reserved.order_id));
    const before = await countOrders(u.orgId);

    const retry = await tool(u, "submit_draft");
    expect(retry.isError, retry.content?.[0]?.text).toBeUndefined();
    expect(retry.structuredContent.already_submitted).toBe(true);
    expect(retry.structuredContent.order.order_id).toBe(reserved.order_id);
    expect(await countOrders(u.orgId)).toBe(before); // no second order
    expect(await api(u).getDraft()).toBeNull(); // and now the draft is cleared
  });

  it("two submits of the same draft at the same moment create exactly one order", async () => {
    const u = await newUserWithSales("double-click");
    await tool(u, "add_to_draft", { customer_id: 1, items: [{ product_id: 2, quantity: 1 }] });
    const before = await countOrders(u.orgId);
    const [r1, r2] = await Promise.all([tool(u, "submit_draft"), tool(u, "submit_draft")]);
    expect(await countOrders(u.orgId)).toBe(before + 1);
    // Each one either got the order, or (if the first had already cleared the draft) a clear "empty" message.
    const ids = [r1, r2].filter((r) => !r.isError).map((r) => r.structuredContent.order.order_id);
    expect(ids.length).toBeGreaterThan(0);
    expect(new Set(ids).size).toBe(1);
    for (const r of [r1, r2]) if (r.isError) expect(r.content![0]!.text).toContain("empty");
  });

  it("changing the draft after a failed attempt makes it a new order (a new reserved id)", async () => {
    const s = memoryStorage();
    await changeDraft(s, { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] }, 1000);
    const first = await reserveSubmit(s);
    const again = await reserveSubmit(s);
    expect(first.ok && again.ok && first.order_id === again.order_id).toBe(true);
    await changeDraft(s, { items: [{ product_id: 2, quantity: 1 }] }, 2000);
    const third = await reserveSubmit(s);
    expect(first.ok && third.ok && first.order_id !== third.order_id).toBe(true);
    // finishSubmit only clears the draft it was given.
    expect(first.ok && (await finishSubmit(s, first.draft.draft_id, first.order_id))).toBe(false);
    expect(third.ok && (await finishSubmit(s, third.draft.draft_id, third.order_id))).toBe(true);
    expect(await readDraft(s)).toBeNull();
  });
});

describe("per-user write rate limit: 20 per minute", () => {
  it("of 25 truly simultaneous calls to one user's object, exactly 20 pass", async () => {
    const u = await newUser("burst-object");
    const stub = api(u);
    const results = await Promise.all(Array.from({ length: 25 }, () => stub.checkWriteLimit()));
    expect(results.filter((r) => r.allowed)).toHaveLength(RATE_LIMIT);
    const refused = results.filter((r) => !r.allowed);
    expect(refused).toHaveLength(5);
    for (const r of refused) if (!r.allowed) expect(r.retry_after_seconds).toBeGreaterThanOrEqual(55);
  });

  it("through /mcp: 25 simultaneous write calls, 20 run and 5 get a recoverable error that says when to retry", async () => {
    const u = await newUser("burst-mcp");
    const replies = await Promise.all(Array.from({ length: 25 }, () => tool(u, "clear_draft")));
    const ok = replies.filter((r) => !r.isError);
    const limited = replies.filter((r) => r.isError);
    expect(ok).toHaveLength(20);
    expect(limited).toHaveLength(5);
    for (const r of limited) {
      const text = r.content![0]!.text;
      expect(text).toContain("Rate limit reached");
      expect(text).toMatch(/Try again in \d+ second\(s\), at \d{4}-\d\d-\d\dT/);
      expect(text).toContain("Retrying sooner will not work");
    }
    // Every write tool is checked, the old ones too, and before anything else runs.
    const settings = await tool(u, "update_company_settings", { sales_threshold: 5 });
    expect(settings.isError).toBe(true);
    expect(settings.content![0]!.text).toContain("Rate limit reached");
    expect((await tool(u, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] })).content![0]!.text).toContain("Rate limit reached");
    // Read tools still work.
    expect((await tool(u, "view_draft")).isError).toBeUndefined();
  });

  it("one user's limit never touches another user's, even in the same company", async () => {
    const owner = await newUser("limit-owner");
    const colleague = await alsoMemberOf(await newUser("colleague"), owner.orgId);
    await Promise.all(Array.from({ length: 20 }, () => api(owner).checkWriteLimit()));
    expect((await api(owner).checkWriteLimit()).allowed).toBe(false);
    expect((await api(colleague).checkWriteLimit()).allowed).toBe(true);
    const r = await tool(colleague, "clear_draft");
    expect(r.isError).toBeUndefined();
  });

  it("is a sliding one-minute window, and refused calls do not push the retry time further away", async () => {
    const s = memoryStorage();
    const t0 = 1_000_000;
    for (let i = 0; i < RATE_LIMIT; i++) expect((await takeWriteSlot(s, t0 + i * 1000)).allowed).toBe(true);
    const refused = await takeWriteSlot(s, t0 + 30_000);
    expect(refused).toMatchObject({ allowed: false, retry_after_seconds: 30 });
    // Hammering does not change the answer ...
    for (let i = 0; i < 10; i++) await takeWriteSlot(s, t0 + 31_000);
    expect(await takeWriteSlot(s, t0 + 40_000)).toMatchObject({ allowed: false, retry_after_seconds: 20 });
    // ... and exactly one minute after the oldest call, that call leaves the window and ONE slot is free again.
    expect((await takeWriteSlot(s, t0 + RATE_WINDOW_MS - 1)).allowed).toBe(false);
    expect((await takeWriteSlot(s, t0 + RATE_WINDOW_MS)).allowed).toBe(true);
    expect((await takeWriteSlot(s, t0 + RATE_WINDOW_MS + 1)).allowed).toBe(false);
  });
});

describe("alarm: a draft untouched for 24 hours is cleared", () => {
  it("every change sets the alarm to one day after it", async () => {
    const u = await newUserWithSales("alarm-set");
    await tool(u, "add_to_draft", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    await runInDurableObject(stubOf(u), async (_instance: UserState, state: DurableObjectState) => {
      const draft = (await state.storage.get("draft")) as Draft;
      expect(await state.storage.getAlarm()).toBe(draft.updated_at + DRAFT_TTL_MS);
    });
  });

  it("the alarm clears a stale draft and keeps a fresh one", async () => {
    const stale = await newUser("alarm-stale");
    const fresh = await newUser("alarm-fresh");
    await api(stale).changeDraft({ customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    await api(fresh).changeDraft({ customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    // Make one draft look 25 hours old.
    await runInDurableObject(stubOf(stale), async (_instance: UserState, state: DurableObjectState) => {
      const draft = (await state.storage.get("draft")) as Draft;
      await state.storage.put("draft", { ...draft, updated_at: Date.now() - 25 * 60 * 60 * 1000 });
    });
    expect(await runDurableObjectAlarm(stubOf(stale))).toBe(true);
    expect(await api(stale).getDraft()).toBeNull();

    expect(await runDurableObjectAlarm(stubOf(fresh))).toBe(true);
    expect(await api(fresh).getDraft()).not.toBeNull();
    // ... and it set itself again for the fresh draft's own expiry.
    await runInDurableObject(stubOf(fresh), async (_instance: UserState, state: DurableObjectState) => {
      expect(await state.storage.getAlarm()).not.toBeNull();
    });
  });

  it("expireDraft, as plain logic: clears at exactly 24 h, reschedules before", async () => {
    const s = memoryStorage();
    await changeDraft(s, { items: [{ product_id: 1, quantity: 1 }] }, 0);
    expect(s.alarm).toBe(DRAFT_TTL_MS);
    expect(await expireDraft(s, DRAFT_TTL_MS - 1)).toBe("rescheduled");
    expect(await expireDraft(s, DRAFT_TTL_MS)).toBe("cleared");
    expect(await readDraft(s)).toBeNull();
    expect(await expireDraft(s, DRAFT_TTL_MS + 5)).toBe("nothing");
  });
});
