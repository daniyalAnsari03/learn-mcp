// Step 15: a user's WEBHOOK SUBSCRIPTIONS, and the ledger that makes a
// duplicate delivery harmless. Both live in that user's UserState Durable
// Object (step 11), named org:<orgId>:user:<userId> from the verified token.
//
// WHY PER USER (and not one object per company): the spec keys a webhook
// subscription by (principal, url, event name, arguments), so a user's own
// object is its natural home, the company and user are part of its NAME, and
// one user can never see or change another's subscriptions or secrets. The
// cost: a company-wide event (sales.threshold_reached) must find every
// subscribed user. The queue consumer does that by reading the company's
// CURRENT members from D1 and asking each one's object, which also means a
// removed member gets nothing from the next event on (authority at run time).
// NOTES.md has the trade-off in full.
//
// Plain TypeScript over a small storage interface (ctx.storage in production,
// a Map in unit tests). The object runs one call at a time, so "claim" below
// is atomic: two copies of the same queue message can never both send.

import { z } from "zod";
import type { StateStorage } from "./user-state";

/** At most this many webhook subscriptions per user. */
export const MAX_SUBSCRIPTIONS = 10;
/** The longest time a subscription is granted for; the client refreshes before refreshBefore. */
export const MAX_TTL_MS = 24 * 60 * 60 * 1000;
/** A claim not finished within this time (the consumer crashed) may be claimed again. */
export const CLAIM_TIMEOUT_MS = 60_000;
/** How many delivery records the ledger keeps (newest). */
export const LEDGER_SIZE = 500;
/**
 * A webhook gets this many tries for one event (the first send and the events
 * queue's 3 retries), then that delivery is given up. The event stays
 * pollable, and the subscriber's other events are not affected.
 */
export const MAX_ATTEMPTS = 4;

const subscription = z.object({
  id: z.string(),
  name: z.string(),
  url: z.string(),
  secret: z.string(),
  createdAt: z.number(),
  refreshBefore: z.number(),
  // Second-AI review: the outbox cursor at subscribe time. Only events after
  // it are delivered, so a new subscriber never gets older waiting events.
  startCursor: z.string().regex(/^\d{1,19}$/).default("0"),
});
export type Subscription = z.output<typeof subscription>;
const subscriptions = z.array(subscription);

// Second-AI review: "sending" (claimed, with the claim's token) is kept apart
// from "done", so a second drain that finds a claim in progress knows the
// event is NOT delivered yet. "failed" may be claimed again; "gave_up" is final.
const ledger = z.record(
  z.string(),
  z.object({
    state: z.enum(["sending", "done", "failed", "gave_up"]),
    at: z.number(),
    token: z.string().optional(),
    attempts: z.number().int().min(0).default(0),
  }),
);

const SUBS_KEY = "events:subs";
const LEDGER_KEY = "events:ledger";

async function readSubs(storage: StateStorage): Promise<Subscription[]> {
  const parsed = subscriptions.safeParse(await storage.get(SUBS_KEY));
  return parsed.success ? parsed.data : [];
}

/** The subscription id: derived from url + name (the user is already the object), so the same subscribe twice is the same id. */
export async function subscriptionIdOf(name: string, url: string): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${name}\n${url}`)));
  return `sub_${[...hash.slice(0, 12)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

export type SubscribeResult = { ok: true; id: string; refreshBefore: number; startCursor: string } | { ok: false; reason: "limit" };

/**
 * Creates the subscription, or refreshes it (new secret, new expiry) when the
 * same url + name is subscribed again: an idempotent upsert, as the spec asks.
 */
export async function subscribe(
  storage: StateStorage,
  input: { name: string; url: string; secret: string; ttlMs: number | null; startCursor: string },
  now: number,
): Promise<SubscribeResult> {
  const id = await subscriptionIdOf(input.name, input.url);
  const refreshBefore = now + Math.min(input.ttlMs ?? MAX_TTL_MS, MAX_TTL_MS);
  const live = (await readSubs(storage)).filter((s) => s.refreshBefore > now);
  const existing = live.find((s) => s.id === id);
  if (!existing && live.length >= MAX_SUBSCRIPTIONS) return { ok: false, reason: "limit" };
  const next = live.filter((s) => s.id !== id);
  // A refresh keeps the original start point: refreshing never re-sends or skips events.
  const startCursor = existing?.startCursor ?? input.startCursor;
  next.push({ id, name: input.name, url: input.url, secret: input.secret, createdAt: existing?.createdAt ?? now, refreshBefore, startCursor });
  await storage.put(SUBS_KEY, next);
  return { ok: true, id, refreshBefore, startCursor };
}

/** Removes the url + name subscription. false if there was none. */
export async function unsubscribe(storage: StateStorage, name: string, url: string, now: number): Promise<boolean> {
  const id = await subscriptionIdOf(name, url);
  const live = (await readSubs(storage)).filter((s) => s.refreshBefore > now);
  const next = live.filter((s) => s.id !== id);
  await storage.put(SUBS_KEY, next);
  return next.length !== live.length;
}

/** The user's live subscriptions, WITHOUT their secrets. */
export async function listSubscriptions(storage: StateStorage, now: number): Promise<Omit<Subscription, "secret">[]> {
  return (await readSubs(storage)).filter((s) => s.refreshBefore > now).map(({ secret: _secret, ...rest }) => rest);
}

export type DeliveryTarget = { id: string; url: string; secret: string; token: string };

/** busy: deliveries another worker is sending right now, so the event is not finished yet. */
export type ClaimResult = { targets: DeliveryTarget[]; busy: number };

/**
 * DEDUPLICATION. Claims every live subscription of this user that matches
 * the event, started before it, and has not had it yet. A pair (event,
 * subscription) already delivered or given up is skipped, so a queue message
 * that arrives twice sends nothing the second time. A pair another worker is
 * sending right now is counted as busy (second-AI review): the caller must
 * not mark the event published until that send has finished.
 */
export async function claimDeliveries(storage: StateStorage, event: { eventId: string; name: string; cursor: string }, now: number): Promise<ClaimResult> {
  const subs = (await readSubs(storage)).filter((s) => s.refreshBefore > now && s.name === event.name && BigInt(event.cursor) > BigInt(s.startCursor));
  if (subs.length === 0) return { targets: [], busy: 0 };
  const parsed = ledger.safeParse(await storage.get(LEDGER_KEY));
  const book = parsed.success ? parsed.data : {};
  const targets: DeliveryTarget[] = [];
  let busy = 0;
  for (const s of subs) {
    const key = `${event.eventId}|${s.id}`;
    const entry = book[key];
    if (entry && (entry.state === "done" || entry.state === "gave_up")) continue;
    if (entry && entry.state === "sending" && now - entry.at < CLAIM_TIMEOUT_MS) {
      busy++;
      continue;
    }
    // A new token for every claim: a worker whose claim timed out cannot finish the newer one.
    const token = crypto.randomUUID();
    book[key] = { state: "sending", at: now, token, attempts: entry?.attempts ?? 0 };
    targets.push({ id: s.id, url: s.url, secret: s.secret, token });
  }
  if (targets.length > 0) await storage.put(LEDGER_KEY, trim(book));
  return { targets, busy };
}

export type FinishState = "done" | "failed" | "gave_up" | "stale";

/**
 * Records how a claimed send ended. Only the worker holding the current claim
 * (same token) may finish it; anyone else gets "stale" and changes nothing.
 * A failure is "failed" (may be claimed again) until MAX_ATTEMPTS, or at once
 * when final is set (the dead-letter consumer), then "gave_up".
 */
export async function finishDelivery(
  storage: StateStorage,
  claim: { eventId: string; subscriptionId: string; token: string },
  outcome: { ok: boolean; final?: boolean },
  now: number,
): Promise<FinishState> {
  const parsed = ledger.safeParse(await storage.get(LEDGER_KEY));
  const book = parsed.success ? parsed.data : {};
  const key = `${claim.eventId}|${claim.subscriptionId}`;
  const entry = book[key];
  if (!entry || entry.state !== "sending" || entry.token !== claim.token) return "stale";
  const attempts = entry.attempts + 1;
  const state: FinishState = outcome.ok ? "done" : outcome.final || attempts >= MAX_ATTEMPTS ? "gave_up" : "failed";
  book[key] = { state, at: now, attempts };
  await storage.put(LEDGER_KEY, trim(book));
  return state;
}

/** Keeps the newest LEDGER_SIZE records, so the ledger never grows without end. */
function trim(book: z.output<typeof ledger>): z.output<typeof ledger> {
  const entries = Object.entries(book);
  if (entries.length <= LEDGER_SIZE) return book;
  return Object.fromEntries(entries.sort((a, b) => b[1].at - a[1].at).slice(0, LEDGER_SIZE));
}
