import { exports as workerExports } from "cloudflare:workers";
// Step 15: the Cloudflare edge of event publishing. The ONLY file that
// touches the EVENTS queue binding. The rules are plain TypeScript in
// event-delivery.ts.
//
//   PRODUCER  create_order, submit_draft, the import consumer -> sendDrain() -> EVENTS
//   CONSUMER  index.ts queue() -> consumeEventBatch() -> handleEventMessage()
//   DLQ       index.ts queue() -> consumeEventBatch() -> handleEventDeadLetter()

import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import { drainMessage, handleEventDeadLetter, handleEventMessage, type EventDeps, type EventMessage, type EventVerdict } from "./event-delivery";
import { d1MembershipStore } from "./membership-d1";
import { logPrefix, tenantObjectName, type TenantEnvelope } from "./tenant";
import { importMessageSchema } from "./imports";
import { neonTenantDirectory } from "./tenant-directory";
import { retryDelay } from "./import-queue";
import type { UserStateApi } from "./user-state";
import { errorType, logEvent, withSpan } from "./observability";

/** The events queue's name ends like this (see cloudflare.config.ts); its dead-letter queue adds "-dlq". */
export const EVENTS_QUEUE_SUFFIX = "-events";
export const EVENTS_DLQ_SUFFIX = "-events-dlq";

export function isEventsQueue(name: string): boolean {
  return name.endsWith(EVENTS_QUEUE_SUFFIX) || name.endsWith(EVENTS_DLQ_SUFFIX);
}

/**
 * Asks the queue to publish the company's waiting events. Called AFTER the
 * order's transaction committed. If the send fails, the event is not lost:
 * it waits in the outbox (published_at NULL) and the company's next drain
 * picks it up, and clients that poll read the outbox directly.
 */
export async function sendDrain(envelope: TenantEnvelope, queue: Queue<EventMessage> = env.EVENTS as Queue<EventMessage>): Promise<void> {
  // Step 17: a "queue.send" span in the request's trace.
  await withSpan("queue.send", { queue: "events", messages: 1, org_id: envelope.orgId }, () => queue.send(drainMessage(envelope), { contentType: "json" }));
}

/** The same, but never throws: used after a commit, where the tool has already succeeded. */
export async function sendDrainQuietly(envelope: TenantEnvelope): Promise<void> {
  try {
    await sendDrain(envelope);
  } catch (error) {
    // The outbox keeps the event; the company's next drain publishes it.
    logEvent({ event: "queue_send_failed", queue: "events", org_id: envelope.orgId, request_id: envelope.requestId, error_type: errorType(error) }, "warn");
  }
}

/**
 * Step 15: imported orders write their events too (createOrder). After an
 * import batch, ask for a drain of each company the batch wrote to. The
 * company comes from each message's own envelope.
 */
export async function drainAfterImports(batch: MessageBatch<unknown>): Promise<void> {
  const seen = new Set<string>();
  for (const message of batch.messages) {
    const parsed = importMessageSchema.safeParse(message.body);
    if (!parsed.success || seen.has(parsed.data.envelope.orgId)) continue;
    seen.add(parsed.data.envelope.orgId);
    await sendDrainQuietly(parsed.data.envelope);
  }
}

/** The real dependencies: D1 for members, the tenant router for Neon, each member's UserState object, and the global fetch. */
export function eventDeps(): EventDeps {
  return {
    async withCompany(envelope, fn) {
      const placement = await neonTenantDirectory().placementOf(envelope.orgId);
      return forTenant({ orgId: envelope.orgId, ...placement, requestId: envelope.requestId }, fn);
    },
    members: d1MembershipStore(env.AUTH_DB),
    // Named from the envelope's company and a member of THAT company, like userStateFor().
    subscriberState: (orgId, userId) => workerExports.UserState.getByName(tenantObjectName({ orgId, userId })) as unknown as UserStateApi,
    fetcher: (input, init) => fetch(input, init),
    sendDrain,
    log: (line) => console.log(line),
  };
}

/** Handles one delivery of the events queue or its dead-letter queue; each message is acked or retried on its own. */
export async function consumeEventBatch(batch: MessageBatch<unknown>, deps: EventDeps = eventDeps()): Promise<void> {
  const deadLetter = batch.queue.endsWith(EVENTS_DLQ_SUFFIX);
  for (const message of batch.messages) {
    let verdict: EventVerdict;
    try {
      verdict = deadLetter ? await handleEventDeadLetter(message.body, deps) : await handleEventMessage(message.body, deps);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      console.error(`[events${deadLetter ? "-dlq" : ""}] drain will be retried`, { code: typeof code === "string" ? code : (error as Error).name, attempts: message.attempts });
      verdict = "retry";
    }
    if (verdict === "ack") message.ack();
    else message.retry({ delaySeconds: retryDelay(message.attempts) });
  }
}
