// Step 11: the per-user state that lives in ONE UserState Durable Object per
// signed-in user (named org:<orgId>:user:<userId>, see user-state-do.ts).
//
// Plain TypeScript: every function here gets a small storage object and the
// current time, so it never touches a Cloudflare binding and is easy to test.
// The Durable Object class is only the thin edge that calls these functions.
//
// Two kinds of state:
//   1. a DRAFT ORDER built over several tool calls (add_to_draft, view_draft,
//      clear_draft, submit_draft), and
//   2. a WRITE RATE LIMIT: at most 20 write-tool calls per user per minute.
// Both must be exact. A Durable Object handles one user's calls one at a time
// (storage calls keep its "input gate" closed), so two parallel calls can never
// both read the same old count, which Workers KV could not promise.

import { z } from "zod";
import type { ClaimResult, FinishState, SubscribeResult, Subscription } from "./event-subscriptions";

/** At most this many write-tool calls per user ... */
export const RATE_LIMIT = 20;
/** ... in any rolling window of this length (a sliding window, not a clock minute). */
export const RATE_WINDOW_MS = 60_000;
/** A draft nobody changed for this long is cleared by the object's alarm. */
export const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;
/** Same limits as create_order, so a draft that fits here also fits an order. */
export const MAX_DRAFT_LINES = 20;
export const MAX_QUANTITY = 10_000;

/** The part of Durable Object storage these functions use (ctx.storage in production, a Map in unit tests). */
export interface StateStorage {
  get<T = unknown>(key: string): Promise<T | undefined>;
  put<T>(key: string, value: T): Promise<void>;
  delete(key: string): Promise<boolean>;
  setAlarm(scheduledTime: number): Promise<void>;
}

// ---------------------------------------------------------------- rate limit

export type RateDecision =
  | { allowed: true; limit: number; remaining: number }
  | { allowed: false; limit: number; retry_after_seconds: number; retry_at: string };

const rateLog = z.array(z.number());

/**
 * Takes one write slot if the user has one left. The log holds the times of
 * the calls that were ALLOWED in the last minute; refused calls are not added,
 * so hammering the tool does not push the retry time further away.
 */
export async function takeWriteSlot(storage: StateStorage, now: number): Promise<RateDecision> {
  const parsed = rateLog.safeParse(await storage.get("rate"));
  const recent = (parsed.success ? parsed.data : []).filter((t) => t > now - RATE_WINDOW_MS).sort((a, b) => a - b);
  if (recent.length >= RATE_LIMIT) {
    // The oldest call in the window leaves it first; that frees the next slot.
    const retryAt = recent[0]! + RATE_WINDOW_MS;
    return {
      allowed: false,
      limit: RATE_LIMIT,
      retry_after_seconds: Math.max(1, Math.ceil((retryAt - now) / 1000)),
      retry_at: new Date(retryAt).toISOString(),
    };
  }
  recent.push(now);
  await storage.put("rate", recent);
  return { allowed: true, limit: RATE_LIMIT, remaining: RATE_LIMIT - recent.length };
}

/** The error the model reads: what happened, exactly when to try again, and that trying sooner will not work. */
export function rateLimitText(d: Extract<RateDecision, { allowed: false }>, tool: string): string {
  return (
    `Rate limit reached: ${tool} was not run. Each user may make at most ${d.limit} write calls (creating, changing or deleting things) per minute, and you have used them all. ` +
    `Try again in ${d.retry_after_seconds} second(s), at ${d.retry_at}. Retrying sooner will not work: every call before then is refused the same way. ` +
    `Read-only tools (for example view_draft or list_orders) still work now.`
  );
}

// ---------------------------------------------------------------- draft order

const lineSchema = z.object({ product_id: z.number().int().positive(), quantity: z.number().int().min(1).max(MAX_QUANTITY) });

export const draftSchema = z.object({
  draft_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  customer_id: z.number().int().positive().nullable(),
  items: z.array(lineSchema).max(MAX_DRAFT_LINES),
  created_at: z.number(),
  /** Last change (ms since 1970). The alarm clears the draft DRAFT_TTL_MS after this. */
  updated_at: z.number(),
  /**
   * Set by the first submit attempt and kept until the order is saved: every
   * retry of the SAME draft uses the SAME order id, so a retry after a failure
   * finds the saved order instead of creating a second one. Any change to the
   * draft resets it (a changed draft is a new order).
   */
  reserved_order_id: z.string().regex(/^SO-D[A-Z0-9]{9}$/).nullable(),
});
export type Draft = z.output<typeof draftSchema>;

/** One change to the draft. Validated by the tool's Zod schema before it gets here. */
export type DraftChange = {
  customer_id?: number;
  items?: { product_id: number; quantity: number }[];
  remove_product_ids?: number[];
};

export type DraftResult = { ok: true; draft: Draft } | { ok: false; error: string };

export async function readDraft(storage: StateStorage): Promise<Draft | null> {
  const parsed = draftSchema.safeParse(await storage.get("draft"));
  return parsed.success ? parsed.data : null;
}

async function saveDraft(storage: StateStorage, draft: Draft): Promise<void> {
  await storage.put("draft", draft);
  // (Re)arm the clean-up alarm: one day after this change.
  await storage.setAlarm(draft.updated_at + DRAFT_TTL_MS);
}

/**
 * Applies one change: sets the customer, ADDS quantities for products already
 * in the draft, and removes products. Starts a new draft if there is none.
 * Refuses (and changes nothing) if the draft would break create_order's limits.
 */
export async function changeDraft(storage: StateStorage, change: DraftChange, now: number, newId: () => string = () => crypto.randomUUID()): Promise<DraftResult> {
  const current = await readDraft(storage);
  const draft: Draft = current
    ? { ...current, items: current.items.map((i) => ({ ...i })) }
    : { draft_id: newId(), customer_id: null, items: [], created_at: now, updated_at: now, reserved_order_id: null };

  if (change.customer_id !== undefined) draft.customer_id = change.customer_id;
  for (const id of change.remove_product_ids ?? []) draft.items = draft.items.filter((i) => i.product_id !== id);
  for (const item of change.items ?? []) {
    const line = draft.items.find((i) => i.product_id === item.product_id);
    if (line) line.quantity += item.quantity;
    else draft.items.push({ ...item });
  }
  const tooMany = draft.items.find((i) => i.quantity > MAX_QUANTITY);
  if (tooMany) return { ok: false, error: `Product ${tooMany.product_id} would have ${tooMany.quantity} units; one line can hold at most ${MAX_QUANTITY}. Nothing was changed.` };
  if (draft.items.length > MAX_DRAFT_LINES) return { ok: false, error: `A draft can hold at most ${MAX_DRAFT_LINES} different products. Nothing was changed; remove a product first.` };

  draft.updated_at = now;
  draft.reserved_order_id = null; // a changed draft is a new order
  await saveDraft(storage, draft);
  return { ok: true, draft };
}

export async function clearDraft(storage: StateStorage): Promise<boolean> {
  return storage.delete("draft");
}

export type Reservation = { ok: true; draft: Draft; order_id: string } | { ok: false; error: string };

/**
 * Step 1 of submit: checks the draft is complete and reserves its order id
 * (or returns the one reserved by an earlier attempt). Nothing is cleared here.
 */
export async function reserveSubmit(storage: StateStorage, newOrderId: () => string = draftOrderId): Promise<Reservation> {
  const draft = await readDraft(storage);
  if (!draft || draft.items.length === 0) return { ok: false, error: "Your draft order is empty. Add a customer and products with add_to_draft first." };
  if (draft.customer_id === null) return { ok: false, error: "Your draft has no customer yet. Call add_to_draft with customer_id, then submit again." };
  if (draft.reserved_order_id) return { ok: true, draft, order_id: draft.reserved_order_id };
  const reserved = { ...draft, reserved_order_id: newOrderId() };
  await storage.put("draft", reserved); // same updated_at: reserving is not a change by the user
  return { ok: true, draft: reserved, order_id: reserved.reserved_order_id };
}

/**
 * Step 3 of submit, ONLY after the order is saved in Neon: clears the draft,
 * but only if it is still the draft that was submitted (same id and order id).
 */
export async function finishSubmit(storage: StateStorage, draftId: string, orderId: string): Promise<boolean> {
  const draft = await readDraft(storage);
  if (!draft || draft.draft_id !== draftId || draft.reserved_order_id !== orderId) return false;
  return storage.delete("draft");
}

/** An order id for a draft: "SO-D" + 9 characters. "D" marks orders that came from a draft. */
export function draftOrderId(): string {
  return `SO-D${crypto.randomUUID().replace(/-/g, "").slice(0, 9).toUpperCase()}`;
}

// ---------------------------------------------------------------- alarm

/**
 * Runs when the object's alarm fires. Clears the draft if nobody changed it for
 * DRAFT_TTL_MS; if it was changed since the alarm was set, sets a new alarm.
 * Returns what it did (for tests and logs).
 */
export async function expireDraft(storage: StateStorage, now: number): Promise<"cleared" | "rescheduled" | "nothing"> {
  const draft = await readDraft(storage);
  if (!draft) {
    await storage.delete("draft"); // also removes a value that no longer parses
    return "nothing";
  }
  const due = draft.updated_at + DRAFT_TTL_MS;
  if (now >= due) {
    await storage.delete("draft");
    return "cleared";
  }
  await storage.setAlarm(due);
  return "rescheduled";
}

/** What the tools call. The Durable Object stub provides it in production. */
export interface UserStateApi {
  checkWriteLimit(): Promise<RateDecision>;
  getDraft(): Promise<Draft | null>;
  changeDraft(change: DraftChange): Promise<DraftResult>;
  clearDraft(): Promise<boolean>;
  reserveSubmit(): Promise<Reservation>;
  finishSubmit(draftId: string, orderId: string): Promise<boolean>;
  // Step 15: webhook subscriptions and the delivery ledger (event-subscriptions.ts).
  subscribeEvents(input: { name: string; url: string; secret: string; ttlMs: number | null; startCursor: string }): Promise<SubscribeResult>;
  unsubscribeEvents(name: string, url: string): Promise<boolean>;
  listEventSubscriptions(): Promise<Omit<Subscription, "secret">[]>;
  claimDeliveries(event: { eventId: string; name: string; cursor: string }): Promise<ClaimResult>;
  finishDelivery(claim: { eventId: string; subscriptionId: string; token: string }, outcome: { ok: boolean; final?: boolean }): Promise<FinishState>;
  // Step 16: marks a confirmation nonce used (confirm.ts). false = already used (a replay).
  useConfirmation(nonce: string, expiresAt: number): Promise<boolean>;
}
