// Step 15: PUBLISHING events from the outbox to webhook subscribers. Runs in
// the events queue consumer (event-queue.ts is the Cloudflare edge). Plain
// TypeScript with injected dependencies, so tests drive it step by step.
//
//   create_order (and submit_draft, imports) -> outbox row, same transaction
//   -> after COMMIT: a "drain" message {envelope} on learn-mcp-step-15-events
//   -> drainOutbox(): read the company's unpublished events (RLS, the
//      envelope's company), read the company's CURRENT members from D1, and
//      for each member ask their UserState object which of their webhook
//      subscriptions still need the event (claimDeliveries: a copy that was
//      already sent is skipped), send, record the result, then mark the event
//      published.
//
// A slow or broken webhook never blocks a tool call: the tool only put a
// small message on the queue. A failed send is retried with the message
// (30 s, 60 s, 120 s). Each (event, subscription) counts its own tries in the
// subscriber's ledger and is given up after MAX_ATTEMPTS; the event is then
// published (it stays pollable). If a message still reaches the dead-letter
// queue (for example the drain itself kept crashing), that consumer runs one
// last drain that gives up every delivery still failing.
//
// TENANT ISOLATION: the company comes only from the message's envelope.
// Events are read under that company's row-level security, and only that
// company's members' objects (org:<orgId>:user:<userId>) are asked, so an
// event can never reach another company's subscriber.

import { z } from "zod";
import type { Queryable } from "./db";
import { markPublished, unpublishedEvents, type EventOccurrence } from "./events";
import type { ClaimResult, FinishState } from "./event-subscriptions";
import { logPrefix, tenantEnvelopeSchema, type MembershipStore, type TenantEnvelope } from "./tenant";
import { sendWebhook, type Fetcher } from "./webhook";

export const DRAIN_LIMIT = 50;

/** The one message kind on the events queue: "publish what is waiting in this company's outbox". */
export const eventMessageSchema = z.object({ kind: z.literal("drain"), v: z.literal(1), envelope: tenantEnvelopeSchema });
export type EventMessage = z.output<typeof eventMessageSchema>;

export function drainMessage(envelope: TenantEnvelope): EventMessage {
  return { kind: "drain", v: 1, envelope: tenantEnvelopeSchema.parse(envelope) };
}

/** The part of a user's UserState object the publisher uses. */
export type SubscriberState = {
  claimDeliveries(event: { eventId: string; name: string; cursor: string }): Promise<ClaimResult>;
  finishDelivery(claim: { eventId: string; subscriptionId: string; token: string }, outcome: { ok: boolean; final?: boolean }): Promise<FinishState>;
};

export type EventDeps = {
  /** Runs fn in a transaction for the envelope's company (the step 7 tenant router). */
  withCompany<T>(envelope: TenantEnvelope, fn: (db: Queryable) => Promise<T>): Promise<T>;
  members: Pick<MembershipStore, "listMembers">;
  /** The object named org:<orgId>:user:<userId>. */
  subscriberState(orgId: string, userId: string): SubscriberState;
  fetcher: Fetcher;
  /** Puts another drain message on the queue (more events are waiting). */
  sendDrain(envelope: TenantEnvelope): Promise<void>;
  log(line: string): void;
};

/**
 * retryable: deliveries that failed but may be tried again, or that another
 * worker is still sending (busy). Only then is the queue message retried.
 */
export type DrainResult = { events: number; sent: number; failed: number; gaveUp: number; busy: number; retryable: number; published: number; more: boolean };

/** The webhook body: the event occurrence, exactly as a poll returns it. */
export function webhookBody(event: EventOccurrence): string {
  return JSON.stringify({ eventId: event.eventId, name: event.name, timestamp: event.timestamp, data: event.data, cursor: event.cursor });
}

/**
 * Publishes the company's waiting events once. Safe to run twice for the same
 * events, even at the same moment: the ledger in each subscriber's object
 * skips what was already sent, and an event is marked published ONLY when
 * every delivery for it is finished (done or given up). A delivery another
 * worker is still sending keeps the event unpublished (second-AI review).
 * final: the dead-letter consumer's last try, which gives up every failure.
 */
export async function drainOutbox(envelope: TenantEnvelope, deps: EventDeps, options: { final?: boolean } = {}): Promise<DrainResult> {
  const orgId = envelope.orgId;
  const prefix = `[${logPrefix(envelope)}events:service:event-publisher]`;
  const events = await deps.withCompany(envelope, (db) => unpublishedEvents(db, orgId, DRAIN_LIMIT));
  const result: DrainResult = { events: events.length, sent: 0, failed: 0, gaveUp: 0, busy: 0, retryable: 0, published: 0, more: events.length === DRAIN_LIMIT };
  if (events.length === 0) return result;

  // The company's members NOW (not when the order was made): a removed user
  // gets nothing from here on. Only this company's members are listed.
  const members = await deps.members.listMembers(orgId);
  const done: string[] = [];
  for (const event of events) {
    let finished = true;
    for (const member of members) {
      const state = deps.subscriberState(orgId, member.userId);
      const { targets, busy } = await state.claimDeliveries({ eventId: event.eventId, name: event.name, cursor: event.cursor });
      if (busy > 0) {
        result.busy += busy;
        finished = false;
      }
      for (const target of targets) {
        const sent = await sendWebhook(target, `msg_${event.eventId.replace(/-/g, "")}`, webhookBody(event), deps.fetcher);
        const outcome = await state.finishDelivery({ eventId: event.eventId, subscriptionId: target.id, token: target.token }, { ok: sent.ok, final: options.final });
        if (sent.ok) result.sent++;
        else {
          result.failed++;
          // The reason category only: never the URL, the secret or the payload.
          deps.log(`${prefix} webhook ${target.id} failed: ${sent.reason}${outcome === "gave_up" ? " (given up)" : ""}`);
        }
        if (outcome === "gave_up" && !sent.ok) result.gaveUp++;
        // failed: will be tried again; stale: our claim timed out and someone else holds it now.
        if (outcome === "failed" || outcome === "stale") finished = false;
      }
    }
    if (finished) done.push(event.eventId);
  }
  await deps.withCompany(envelope, (db) => markPublished(db, orgId, done));
  result.published = done.length;
  result.retryable = result.events - done.length;
  // Another page only when this one made progress; otherwise the retry of this message handles it.
  if (result.more && done.length > 0) await deps.sendDrain(envelope);
  deps.log(`${prefix} drained ${result.events} event(s): ${result.sent} sent, ${result.failed} failed, ${result.gaveUp} given up, ${result.busy} busy`);
  return result;
}

export type EventVerdict = "ack" | "retry";

/** One queue message. A malformed one is dropped (acked) with a log line; a failed webhook is retried. */
export async function handleEventMessage(body: unknown, deps: EventDeps): Promise<EventVerdict> {
  const parsed = eventMessageSchema.safeParse(body);
  if (!parsed.success) {
    deps.log("[events] dropped a message that is not a valid drain message");
    return "ack";
  }
  const result = await drainOutbox(parsed.data.envelope, deps);
  return result.retryable > 0 ? "retry" : "ack";
}

/**
 * The dead-letter consumer: this company's drain failed every retry. Run one
 * last drain that gives up every webhook delivery still failing, so no event
 * is left waiting in the outbox for ever. Every event stays in the outbox for
 * events/poll and list_recent_events.
 */
export async function handleEventDeadLetter(body: unknown, deps: EventDeps): Promise<EventVerdict> {
  const parsed = eventMessageSchema.safeParse(body);
  if (!parsed.success) return "ack";
  const { envelope } = parsed.data;
  const result = await drainOutbox(envelope, deps, { final: true });
  deps.log(
    `[${logPrefix(envelope)}events-dlq:service:event-publisher] last drain: ${result.published} event(s) published, ${result.gaveUp} delivery(ies) given up, ${result.busy} still busy; all can still be polled`,
  );
  return "ack";
}
