import { exports as workerExports } from "cloudflare:workers";
// STEP 15: events (the MCP Events extension) with a transactional outbox,
// a queue, per-user webhook subscriptions and a list_recent_events fallback.
//
// What these tests prove:
//   - the outbox: create_order writes order.created in the SAME transaction
//     (a refused order writes no event), and sales.threshold_reached is
//     written once per month when the month reaches the company's target;
//   - TENANT ISOLATION: company B never sees company A's events, by poll, by
//     the fallback tool or by webhook, and a subscription lives in the
//     caller's own Durable Object;
//   - DEDUPLICATION: the same event delivered twice reaches a webhook once;
//   - AUTHORITY AT RUN TIME: a member removed from the company gets no more
//     events, even with a live subscription;
//   - webhook URLs are checked by us (https, no IP literal, no private
//     address after DNS, verification handshake), and signed;
//   - a failing webhook is retried, and the dead-letter consumer gives up
//     only on old events, which stay pollable.
// Webhooks go to a fake receiver (test/fake-internet.ts), never the network.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { drainOutbox, handleEventDeadLetter, handleEventMessage, drainMessage } from "../src/event-delivery";
import { eventDeps } from "../src/event-queue";
import { claimDeliveries, finishDelivery, MAX_ATTEMPTS, MAX_SUBSCRIPTIONS, subscribe, subscriptionIdOf } from "../src/event-subscriptions";
import { EVENTS_EXTENSION, SETTLE_MS } from "../src/events";
import { isSpecialIPv4, isSpecialIPv6, MAX_ANSWER_BYTES, secretKeyBytes, sendWebhook, signWebhook, verifyEndpoint, webhookUrlProblem } from "../src/webhook";
import { tenantObjectName } from "../src/tenant";
import type { UserStateApi } from "../src/user-state";
import { envelopeOf } from "../src/tenant";
import type { StateStorage } from "../src/user-state";
import { callTool, newUser, newUserWithSales, rpcRaw, tokenFor, withDb, type TestUser } from "./helpers";

const SECRET = `whsec_${btoa(String.fromCharCode(...new Uint8Array(32).fill(7)))}`;
const tool = async (u: TestUser, name: string, args: Record<string, unknown> = {}) => (await callTool(u, name, args)).result!;
const rpc = async (u: TestUser, method: string, params: Record<string, unknown>) => (await rpcRaw(method, params, u.token)).body;
const envelopeFor = (u: TestUser) => envelopeOf({ orgId: u.orgId, userId: u.id, requestId: crypto.randomUUID().replace(/-/g, "") });
const settle = () => new Promise((resolve) => setTimeout(resolve, SETTLE_MS + 500));

/** A fresh receiver path on the fake webhook host. */
const hookPath = (label: string) => `/${label}-${crypto.randomUUID().slice(0, 8)}`;
const hookUrl = (path: string) => `https://hooks.example.com${path}`;
async function receivedAt(path: string): Promise<{ headers: Record<string, string>; body: string }[]> {
  return (await (await fetch(`https://hooks.example.com/__received${path}`)).json()) as { headers: Record<string, string>; body: string }[];
}
/** Waits until the receiver has at least `n` events (the real queue may deliver them), then returns them. */
async function waitForPublished(orgId: string, eventId: string, seconds = 30) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const row = (await outboxOf(orgId)).find((e) => e.event_id === eventId);
    if (row?.published_at || Date.now() > until) return row?.published_at ?? null;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}
async function waitForReceived(path: string, n: number, seconds = 30) {
  const until = Date.now() + seconds * 1000;
  for (;;) {
    const got = await receivedAt(path);
    if (got.length >= n || Date.now() > until) return got;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

const outboxOf = (orgId: string) =>
  withDb(
    async (db) =>
      (await db.query("SELECT event_id::text AS event_id, name, dedupe_key, data, user_id, published_at FROM events_outbox WHERE org_id = $1 ORDER BY seq", [orgId])).rows as {
        event_id: string;
        name: string;
        dedupe_key: string;
        data: Record<string, any>;
        user_id: string | null;
        published_at: Date | null;
      }[],
  );

async function newOrder(u: TestUser, quantity = 1) {
  const r = await tool(u, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity }] });
  expect(r.isError, JSON.stringify(r)).toBeFalsy();
  return r.structuredContent.order_id as string;
}

async function subscribeHook(u: TestUser, name: string, path: string) {
  return rpc(u, "events/subscribe", { name, arguments: {}, delivery: { mode: "webhook", url: hookUrl(path), secret: SECRET }, cursor: null });
}

async function colleagueOf(u: TestUser, role: "admin" | "member", label: string): Promise<TestUser> {
  const other = await newUser(label);
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), u.orgId, other.id, role, new Date().toISOString())
    .run();
  return { ...other, orgId: u.orgId, token: await tokenFor(other.id, u.orgId) };
}

/** A Map that behaves like the Durable Object storage these functions use. */
function memoryStorage(): StateStorage {
  const map = new Map<string, unknown>();
  return {
    get: async <T>(key: string) => structuredClone(map.get(key)) as T | undefined,
    put: async (key, value) => void map.set(key, structuredClone(value)),
    delete: async (key) => map.delete(key),
    setAlarm: async () => {},
  };
}

describe("webhook safety and signing (plain functions)", () => {
  it("refuses http, IP literals, local names, other ports and user:password in the URL", () => {
    expect(webhookUrlProblem("https://hooks.example.com/in")).toBeNull();
    for (const bad of [
      "http://hooks.example.com/in",
      "https://10.0.0.1/in",
      "https://[::1]/in",
      "https://localhost/in",
      "https://printer.local/in",
      "https://api.internal/in",
      "https://intranet/in",
      "https://hooks.example.com:8443/in",
      "https://user:pw@hooks.example.com/in",
      "not a url",
    ]) {
      expect(webhookUrlProblem(bad), bad).not.toBeNull();
    }
  });

  it("knows the special-purpose address ranges", () => {
    for (const ip of ["10.1.2.3", "127.0.0.1", "169.254.169.254", "172.20.0.1", "192.168.1.1", "100.64.0.1", "0.0.0.0", "224.0.0.1", "203.0.113.5"]) expect(isSpecialIPv4(ip), ip).toBe(true);
    for (const ip of ["93.184.215.14", "8.8.8.8", "1.1.1.1"]) expect(isSpecialIPv4(ip), ip).toBe(false);
    for (const ip of ["::1", "fe80::1", "fc00::1", "fd12::1", "2001:db8::1", "::ffff:10.0.0.1", "ff02::1"]) expect(isSpecialIPv6(ip), ip).toBe(true);
    expect(isSpecialIPv6("2606:4700:4700::1111")).toBe(false);
  });

  it("accepts only whsec_ secrets of 24 to 64 bytes", () => {
    expect(secretKeyBytes(SECRET)).not.toBeNull();
    expect(secretKeyBytes("whsec_c2hvcnQ=")).toBeNull(); // 5 bytes
    expect(secretKeyBytes("my-password")).toBeNull();
  });

  it("signs like Standard Webhooks: v1, base64 HMAC-SHA256 over id.timestamp.body", async () => {
    // The worked example from the Standard Webhooks specification.
    const signature = await signWebhook("whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw", "msg_p5jXN8AQM9LWM0D4loKWxJek", 1614265330, '{"test": 2432232314}');
    expect(signature).toBe("v1,g0hM9SsE+OTPJTGt/tmIKtSyZlE3uFJELVlNIOLJ1OE=");
  });
});

describe("subscriptions and the delivery ledger (plain functions)", () => {
  it("subscribing twice is one subscription with the same id; the 11th is refused", async () => {
    const storage = memoryStorage();
    const now = Date.now();
    const first = await subscribe(storage, { name: "order.created", url: "https://hooks.example.com/x", secret: SECRET, ttlMs: 60_000, startCursor: "0" }, now);
    const again = await subscribe(storage, { name: "order.created", url: "https://hooks.example.com/x", secret: SECRET, ttlMs: null, startCursor: "0" }, now + 1);
    expect(first.ok && again.ok && first.id === again.id).toBe(true);
    for (let i = 1; i < MAX_SUBSCRIPTIONS; i++) {
      expect((await subscribe(storage, { name: "order.created", url: `https://hooks.example.com/${i}`, secret: SECRET, ttlMs: null, startCursor: "0" }, now)).ok).toBe(true);
    }
    expect(await subscribe(storage, { name: "order.created", url: "https://hooks.example.com/eleven", secret: SECRET, ttlMs: null, startCursor: "0" }, now)).toEqual({ ok: false, reason: "limit" });
  });

  it("an event is claimed once per subscription: a duplicate gets nothing, a failed send can be claimed again", async () => {
    const storage = memoryStorage();
    const now = Date.now();
    await subscribe(storage, { name: "order.created", url: "https://hooks.example.com/x", secret: SECRET, ttlMs: null, startCursor: "0" }, now);
    const id = await subscriptionIdOf("order.created", "https://hooks.example.com/x");
    const event = { eventId: crypto.randomUUID(), name: "order.created", cursor: "5" };
    const first = await claimDeliveries(storage, event, now);
    expect(first.targets.map((t) => t.id)).toEqual([id]);
    expect(await claimDeliveries(storage, event, now + 10)).toEqual({ targets: [], busy: 1 }); // the duplicate, while the first is sending
    expect(await finishDelivery(storage, { eventId: event.eventId, subscriptionId: id, token: first.targets[0]!.token }, { ok: false }, now + 20)).toBe("failed");
    const second = await claimDeliveries(storage, event, now + 30);
    expect(second.targets.length).toBe(1);
    expect(await finishDelivery(storage, { eventId: event.eventId, subscriptionId: id, token: second.targets[0]!.token }, { ok: true }, now + 40)).toBe("done");
    expect(await claimDeliveries(storage, event, now + 10 * 60_000)).toEqual({ targets: [], busy: 0 }); // done stays done
    // Another event name, or an expired subscription, gets nothing.
    expect((await claimDeliveries(storage, { eventId: crypto.randomUUID(), name: "sales.threshold_reached", cursor: "5" }, now)).targets).toEqual([]);
    expect((await claimDeliveries(storage, { eventId: crypto.randomUUID(), name: "order.created", cursor: "5" }, now + 2 * 24 * 3600 * 1000)).targets).toEqual([]);
  });

  // Review fix 1: a worker whose claim timed out cannot finish the newer claim.
  it("a stale claim cannot finish a newer one (claim token)", async () => {
    const storage = memoryStorage();
    const now = Date.now();
    await subscribe(storage, { name: "order.created", url: "https://hooks.example.com/t", secret: SECRET, ttlMs: null, startCursor: "0" }, now);
    const id = await subscriptionIdOf("order.created", "https://hooks.example.com/t");
    const event = { eventId: crypto.randomUUID(), name: "order.created", cursor: "9" };
    const old = await claimDeliveries(storage, event, now);
    const newer = await claimDeliveries(storage, event, now + 61_000); // the first claim timed out
    expect(newer.targets.length).toBe(1);
    expect(await finishDelivery(storage, { eventId: event.eventId, subscriptionId: id, token: old.targets[0]!.token }, { ok: true }, now + 62_000)).toBe("stale");
    // Still sending under the newer claim: busy, not done.
    expect((await claimDeliveries(storage, event, now + 63_000)).busy).toBe(1);
  });

  // Review fix 2: tries are counted per delivery, then given up (never stuck).
  it("a delivery is given up after MAX_ATTEMPTS failures, or at once on the final try", async () => {
    const storage = memoryStorage();
    const now = Date.now();
    await subscribe(storage, { name: "order.created", url: "https://hooks.example.com/g", secret: SECRET, ttlMs: null, startCursor: "0" }, now);
    const id = await subscriptionIdOf("order.created", "https://hooks.example.com/g");
    const event = { eventId: crypto.randomUUID(), name: "order.created", cursor: "3" };
    const states: string[] = [];
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      const c = await claimDeliveries(storage, event, now + i);
      states.push(await finishDelivery(storage, { eventId: event.eventId, subscriptionId: id, token: c.targets[0]!.token }, { ok: false }, now + i));
    }
    expect(states).toEqual([...Array(MAX_ATTEMPTS - 1).fill("failed"), "gave_up"]);
    expect(await claimDeliveries(storage, event, now + 100)).toEqual({ targets: [], busy: 0 });
    const other = { eventId: crypto.randomUUID(), name: "order.created", cursor: "4" };
    const c = await claimDeliveries(storage, other, now);
    expect(await finishDelivery(storage, { eventId: other.eventId, subscriptionId: id, token: c.targets[0]!.token }, { ok: false, final: true }, now)).toBe("gave_up");
  });

  // Review fix 5: a subscription only gets events after its start point; a refresh keeps it.
  it("a subscription gets only events after its start cursor, and a refresh keeps the start", async () => {
    const storage = memoryStorage();
    const now = Date.now();
    const sub = { name: "order.created", url: "https://hooks.example.com/s", secret: SECRET, ttlMs: null };
    expect(await subscribe(storage, { ...sub, startCursor: "100" }, now)).toMatchObject({ ok: true, startCursor: "100" });
    expect(await subscribe(storage, { ...sub, startCursor: "200" }, now + 1)).toMatchObject({ ok: true, startCursor: "100" });
    expect((await claimDeliveries(storage, { eventId: crypto.randomUUID(), name: "order.created", cursor: "100" }, now)).targets).toEqual([]);
    expect((await claimDeliveries(storage, { eventId: crypto.randomUUID(), name: "order.created", cursor: "101" }, now)).targets.length).toBe(1);
  });
});

// Review fix 4: answers are never read whole.
describe("webhook answers are read only as far as needed", () => {
  const target = { id: "sub_test", url: "https://hooks.example.com/answer", secret: SECRET };
  const brokenBody = () =>
    new ReadableStream<Uint8Array>({
      pull() {
        throw new Error("connection dropped");
      },
    });
  it("a delivery never reads the answer: a broken body still counts as accepted", async () => {
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://cloudflare-dns.com") ? fetch(input, init) : new Response(brokenBody(), { status: 200 });
    expect(await sendWebhook(target, "msg_x", "{}", fetcher)).toEqual({ ok: true });
  });
  it("verification reads at most MAX_ANSWER_BYTES, and a broken answer fails the handshake", async () => {
    let challenge = "";
    const big = (body: string) => `${JSON.parse(body).challenge}${"x".repeat(5_000_000)}`;
    const fetcher = async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("https://cloudflare-dns.com")) return fetch(input, init);
      challenge = JSON.parse(String(init?.body)).challenge;
      return new Response(big(String(init?.body)), { status: 200 });
    };
    expect(await verifyEndpoint(target, fetcher)).toEqual({ ok: true });
    expect(challenge.length).toBeLessThan(MAX_ANSWER_BYTES);
    const broken = async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("https://cloudflare-dns.com") ? fetch(input, init) : new Response(brokenBody(), { status: 200 });
    expect(await verifyEndpoint(target, broken)).toEqual({ ok: false, reason: "challenge_failed" });
  });
});

describe("the Events extension through /mcp", () => {
  it("server/discover declares it; events/list describes both events; events/stream is Unsupported", async () => {
    const u = await newUser("ev-list");
    expect((await rpc(u, "server/discover", {})).result?.capabilities?.extensions?.[EVENTS_EXTENSION]).toEqual({});
    const list = (await rpc(u, "events/list", {})).result as any;
    expect(list.events.map((e: { name: string }) => e.name)).toEqual(["order.created", "sales.threshold_reached"]);
    expect(list.events[0]).toMatchObject({ delivery: ["poll", "webhook"], payloadSchema: { type: "object", required: expect.arrayContaining(["order_id", "total"]) } });
    const stream = await rpc(u, "events/stream", { name: "order.created", arguments: {}, cursor: null });
    expect(stream.error).toMatchObject({ code: -32026 });
    const unknown = await rpc(u, "events/poll", { name: "order.deleted", arguments: {}, cursor: null });
    expect(unknown.error).toMatchObject({ code: -32023 });
  });

  it("the outbox: an order and its event commit together; a refused order writes no event", async () => {
    const u = await newUserWithSales("ev-outbox");
    const before = (await outboxOf(u.orgId)).length;
    const refused = await tool(u, "create_order", { customer_id: 1, items: [{ product_id: 999999, quantity: 1 }] });
    expect(refused.isError).toBe(true);
    expect((await outboxOf(u.orgId)).length).toBe(before);

    const orderId = await newOrder(u, 2);
    const created = (await outboxOf(u.orgId)).filter((e) => e.name === "order.created");
    expect(created.map((e) => e.dedupe_key)).toContain(orderId);
    const event = created.find((e) => e.dedupe_key === orderId)!;
    expect(event.user_id).toBe(u.id);
    expect(Object.keys(event.data).sort()).toEqual(["customer_name", "lines", "order_date", "order_id", "total"]);
    expect(JSON.stringify(event.data)).not.toMatch(/@|email|city/i); // no personal data in the payload
  });

  it("sales.threshold_reached is written once for the month when the target is reached", async () => {
    const u = await newUserWithSales("ev-threshold");
    // A target far above anything: no event.
    await tool(u, "update_company_settings", { sales_threshold: 1_000_000_000 });
    await newOrder(u);
    expect((await outboxOf(u.orgId)).filter((e) => e.name === "sales.threshold_reached")).toEqual([]);
    // A target this month has already reached: the next order writes it, once.
    await tool(u, "update_company_settings", { sales_threshold: 1 });
    await newOrder(u);
    await newOrder(u);
    const reached = (await outboxOf(u.orgId)).filter((e) => e.name === "sales.threshold_reached");
    expect(reached.length).toBe(1);
    expect(reached[0]!.data).toMatchObject({ month: new Date().toISOString().slice(0, 7), threshold: 1 });
  }, 240_000); // step 20: two settings writes and three orders, each several round trips to Neon in Singapore

  it("TENANT ISOLATION by poll and fallback tool: B never sees A's events", async () => {
    const a = await newUserWithSales("ev-iso-a");
    const b = await newUserWithSales("ev-iso-b");
    const start = (await rpc(a, "events/poll", { name: "order.created", arguments: {}, cursor: null })).result as any;
    expect(start.events).toEqual([]);
    const orderId = await newOrder(a);
    await settle();
    const polled = (await rpc(a, "events/poll", { name: "order.created", arguments: {}, cursor: start.cursor })).result as any;
    expect(polled.events.map((e: any) => e.data.order_id)).toEqual([orderId]);
    expect(polled.cursor).not.toBe(start.cursor);
    const fallback = (await tool(a, "list_recent_events", { name: "order.created" })).structuredContent;
    expect(fallback.events[0].data.order_id).toBe(orderId);

    // B polls from the very beginning, and asks the fallback tool: nothing of A's.
    const bPoll = (await rpc(b, "events/poll", { name: "order.created", arguments: {}, cursor: "0" })).result as any;
    const bTool = (await tool(b, "list_recent_events", { limit: 50 })).structuredContent;
    expect(JSON.stringify(bPoll)).not.toContain(orderId);
    expect(JSON.stringify(bTool)).not.toContain(orderId);
    expect(JSON.stringify(bTool)).not.toContain(polled.events[0].eventId);
    // Arguments that try to name a company are refused: the company comes from the token.
    const forged = await rpc(b, "events/poll", { name: "order.created", arguments: { org_id: a.orgId }, cursor: "0" });
    expect(forged.error).toMatchObject({ code: -32602 });
  }, 120_000);

  it("events/subscribe checks the URL, the secret and the endpoint before saving anything", async () => {
    const u = await newUser("ev-sub-checks");
    const sub = (url: string, secret = SECRET) => rpc(u, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url, secret }, cursor: null });
    expect((await sub("http://hooks.example.com/x")).error).toMatchObject({ code: -32602 });
    expect((await sub("https://10.0.0.7/x")).error).toMatchObject({ code: -32602 });
    expect((await sub("https://private.example.com/x")).error).toMatchObject({ code: -32602, message: expect.stringMatching(/private, local or reserved/) });
    expect((await sub(hookUrl("/x"), "not-a-secret")).error).toMatchObject({ code: -32602 });
    expect((await sub("https://nohandshake.example.com/x")).error).toMatchObject({ code: -32027, data: { reason: "challenge_failed" } });
    const ok = (await sub(hookUrl("/ok"))).result as any;
    expect(ok.id).toMatch(/^sub_[0-9a-f]{24}$/);
    expect(Date.parse(ok.refreshBefore)).toBeGreaterThan(Date.now());
    expect((await rpc(u, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url: hookUrl("/ok") } })).result).toBeDefined();
    expect((await rpc(u, "events/unsubscribe", { name: "order.created", arguments: {}, delivery: { url: hookUrl("/ok") } })).error).toMatchObject({ code: -32023 });
  });
});

describe("second-AI review fixes through /mcp", () => {
  // Review fix 3: with after_cursor the tool pages forward, oldest first, and skips nothing.
  it("list_recent_events with after_cursor pages forward without skipping older events", async () => {
    const u = await newUserWithSales("ev-paging");
    const start = ((await rpc(u, "events/poll", { name: "order.created", arguments: {}, cursor: null })).result as any).cursor as string;
    const ids = [await newOrder(u), await newOrder(u), await newOrder(u)];
    const page1 = (await tool(u, "list_recent_events", { name: "order.created", after_cursor: start, limit: 2 })).structuredContent;
    expect(page1.events.map((e: any) => e.data.order_id)).toEqual(ids.slice(0, 2));
    expect(page1.has_more).toBe(true);
    const page2 = (await tool(u, "list_recent_events", { name: "order.created", after_cursor: page1.cursor, limit: 2 })).structuredContent;
    expect(page2.events.map((e: any) => e.data.order_id)).toEqual([ids[2]]);
    expect(page2.has_more).toBe(false);
  }, 120_000);

  // Review fix 6: the rate limit comes before any DNS lookup or outbound request.
  it("events/subscribe checks the rate limit before looking up the URL", async () => {
    const u = await newUser("ev-sub-rate");
    const state = workerExports.UserState.getByName(tenantObjectName({ orgId: u.orgId, userId: u.id })) as unknown as UserStateApi;
    for (;;) if (!(await state.checkWriteLimit()).allowed) break;
    const r = await rpc(u, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: "https://private.example.com/x", secret: SECRET }, cursor: null });
    // -32025 (limit), not -32602 (the private address found by DNS): no lookup happened.
    expect(r.error).toMatchObject({ code: -32025 });
  });
});

describe("webhook delivery through the outbox and the queue", () => {
  it("TENANT ISOLATION and DEDUPLICATION: A's subscriber gets A's event once, signed; B's subscriber gets nothing", async () => {
    const a = await newUserWithSales("ev-hook-a");
    const b = await newUserWithSales("ev-hook-b");
    const aPath = hookPath("a");
    const bPath = hookPath("b");
    expect((await subscribeHook(a, "order.created", aPath)).result).toBeDefined();
    expect((await subscribeHook(b, "order.created", bPath)).result).toBeDefined();

    const orderId = await newOrder(a);
    // The real local queue delivers the drain message; our own drain runs too. Either way: one delivery.
    await drainOutbox(envelopeFor(a), eventDeps());
    const got = await waitForReceived(aPath, 1);
    expect(got.length).toBe(1);
    const body = JSON.parse(got[0]!.body);
    expect(body).toMatchObject({ name: "order.created", data: { order_id: orderId } });
    // The signature verifies with the subscriber's secret.
    const h = got[0]!.headers;
    expect(h["webhook-signature"]).toBe(await signWebhook(SECRET, h["webhook-id"]!, Number(h["webhook-timestamp"]), got[0]!.body));
    expect(h["x-mcp-subscription-id"]).toBe(await subscriptionIdOf("order.created", hookUrl(aPath)));

    // The same event delivered AGAIN (as if the queue message came twice before it was marked published).
    await withDb((db) => db.query("UPDATE events_outbox SET published_at = NULL WHERE org_id = $1", [a.orgId]));
    const again = await drainOutbox(envelopeFor(a), eventDeps());
    expect(again.sent).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect((await receivedAt(aPath)).length).toBe(1);

    // B's subscriber: nothing at all, not even after B's own drain.
    await drainOutbox(envelopeFor(b), eventDeps());
    expect(await receivedAt(bPath)).toEqual([]);
    // And the event is published once every subscriber has it.
    expect((await outboxOf(a.orgId)).every((e) => e.published_at !== null)).toBe(true);
  }, 120_000);

  it("AUTHORITY AT RUN TIME: a removed member's subscription gets no more events", async () => {
    const boss = await newUserWithSales("ev-removed-boss");
    const member = await colleagueOf(boss, "member", "ev-removed-member");
    const path = hookPath("removed");
    expect((await subscribeHook(member, "order.created", path)).result).toBeDefined();
    await newOrder(boss);
    await drainOutbox(envelopeFor(boss), eventDeps());
    expect((await waitForReceived(path, 1)).length).toBe(1);

    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(member.id, boss.orgId).run();
    await newOrder(boss);
    await drainOutbox(envelopeFor(boss), eventDeps());
    await new Promise((resolve) => setTimeout(resolve, 3000));
    expect((await receivedAt(path)).length).toBe(1);
  }, 120_000);

  it("a failing webhook is retried (the event stays unpublished); the dead-letter consumer gives it up, and it stays pollable", async () => {
    const u = await newUserWithSales("ev-fail");
    expect((await subscribeHook(u, "order.created", hookPath("fail"))).result).toBeDefined();
    await newOrder(u);
    const verdict = await handleEventMessage(drainMessage(envelopeFor(u)), eventDeps());
    expect(verdict).toBe("retry");
    expect((await outboxOf(u.orgId)).some((e) => e.published_at === null)).toBe(true);

    // Review fix 2: the dead-letter consumer does not leave a new event stuck. Its
    // last drain gives up the failing delivery and publishes the event.
    expect(await handleEventDeadLetter(drainMessage(envelopeFor(u)), eventDeps())).toBe("ack");
    const rows = await outboxOf(u.orgId);
    expect(rows.every((e) => e.published_at !== null)).toBe(true);
    expect((await tool(u, "list_recent_events", {})).structuredContent.events.length).toBeGreaterThan(0);
  }, 120_000);

  // Review fix 2: without the dead-letter queue, the queue's own retries end it.
  it("after MAX_ATTEMPTS drains the failing delivery is given up and the message is acked", async () => {
    const u = await newUserWithSales("ev-giveup");
    expect((await subscribeHook(u, "order.created", hookPath("fail"))).result).toBeDefined();
    await newOrder(u);
    const verdicts: string[] = [];
    for (let i = 0; i < MAX_ATTEMPTS; i++) verdicts.push(await handleEventMessage(drainMessage(envelopeFor(u)), eventDeps()));
    expect(verdicts.at(-1)).toBe("ack");
    expect((await outboxOf(u.orgId)).every((e) => e.published_at !== null)).toBe(true);
  }, 120_000);

  // Review fix 1: a second drain that finds a send in progress must NOT publish the event.
  it("an overlapping drain leaves the event unpublished while another worker is sending it", async () => {
    const u = await newUserWithSales("ev-overlap");
    const path = hookPath("overlap");
    expect((await subscribeHook(u, "order.created", path)).result).toBeDefined();
    // Keep the real local queue out of it: take the event's claim ourselves first.
    await withDb((db) => db.query("UPDATE events_outbox SET published_at = NULL WHERE org_id = $1", [u.orgId]));
    const orderId = await newOrder(u);
    const row = (await outboxOf(u.orgId)).find((e) => e.dedupe_key === orderId)!;
    const state = workerExports.UserState.getByName(tenantObjectName({ orgId: u.orgId, userId: u.id })) as unknown as UserStateApi;
    const cursor = (await withDb((db) => db.query("SELECT seq::text AS seq FROM events_outbox WHERE org_id = $1 AND event_id = $2", [u.orgId, row.event_id]))).rows[0].seq as string;
    const held = await state.claimDeliveries({ eventId: row.event_id, name: "order.created", cursor });
    if (held.targets.length === 1) {
      // We hold the claim (the queue did not get there first): the drain must see it as busy.
      const r = await drainOutbox(envelopeFor(u), eventDeps());
      expect(r.busy).toBeGreaterThanOrEqual(1);
      expect((await outboxOf(u.orgId)).find((e) => e.event_id === row.event_id)!.published_at).toBeNull();
      expect(await handleEventMessage(drainMessage(envelopeFor(u)), eventDeps())).toBe("retry");
      // Our "worker" fails; the event is still waiting, and the next drain delivers it.
      await state.finishDelivery({ eventId: row.event_id, subscriptionId: held.targets[0]!.id, token: held.targets[0]!.token }, { ok: false });
      await drainOutbox(envelopeFor(u), eventDeps());
    }
    const got = await waitForReceived(path, 1);
    expect(got.map((g) => JSON.parse(g.body).data.order_id)).toContain(orderId);
    // Step 20: the webhook is RECEIVED before the drain marks the event published (markPublished runs
    // after the send loop), so wait for the mark instead of reading it in the same instant.
    expect(await waitForPublished(u.orgId, row.event_id)).not.toBeNull();
  }, 120_000);

  // Review fix 5: a new subscriber never gets events from before its subscription.
  it("a new subscriber does not get older events still waiting in the outbox; a replay request says truncated", async () => {
    const u = await newUserWithSales("ev-start");
    const before = await newOrder(u);
    await withDb((db) => db.query("UPDATE events_outbox SET published_at = NULL WHERE org_id = $1", [u.orgId]));
    const path = hookPath("start");
    const sub = (await rpc(u, "events/subscribe", { name: "order.created", arguments: {}, delivery: { mode: "webhook", url: hookUrl(path), secret: SECRET }, cursor: "0" })).result as any;
    expect(sub.truncated).toBe(true);
    await drainOutbox(envelopeFor(u), eventDeps());
    await new Promise((resolve) => setTimeout(resolve, 2000));
    expect((await receivedAt(path)).map((g) => JSON.parse(g.body).data.order_id)).not.toContain(before);
    const after = await newOrder(u);
    await drainOutbox(envelopeFor(u), eventDeps());
    expect((await waitForReceived(path, 1)).map((g) => JSON.parse(g.body).data.order_id)).toEqual([after]);
  }, 120_000);
});
