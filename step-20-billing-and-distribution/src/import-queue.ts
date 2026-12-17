// Step 12: the Cloudflare edge of the order imports. The ONLY file that
// touches the queue bindings. The rules themselves (what to write, when to
// refuse, when to retry) are plain TypeScript in imports.ts.
//
//   PRODUCER  bulk_import_orders -> sendImportMessages() -> ORDER_IMPORTS
//   CONSUMER  index.ts queue()   -> consumeImportBatch() -> handleImportMessage()
//   DLQ       index.ts queue()   -> consumeImportBatch() -> handleDeadLetter()

import { env } from "cloudflare:workers";
import { forTenant } from "./db";
import { handleDeadLetter, handleImportMessage, importMessageSchema, type ImportDeps, type ImportMessage, type MessageVerdict } from "./imports";
import { logPrefix } from "./tenant";
import { logEvent, withSpan } from "./observability";
import { d1MembershipStore } from "./membership-d1";
import { neonTenantDirectory } from "./tenant-directory";
import { billingRoute } from "./db";
import { importStartedAt, planStoppedSince } from "./billing";

/** The dead-letter queue's name ends like this (see cloudflare.config.ts). */
export const DEAD_LETTER_SUFFIX = "-dlq";

/** Sends all of one import's messages in ONE call: either every batch is queued or none is (at most 20 messages, well under the 100-message limit). */
export async function sendImportMessages(queue: Queue<ImportMessage>, messages: ImportMessage[]): Promise<void> {
  // Step 17: a "queue.send" span in the request's trace, and one structured log line.
  const first = messages[0];
  await withSpan("queue.send", { queue: "order-imports", messages: messages.length, import_id: first?.import_id }, () =>
    queue.sendBatch(messages.map((body) => ({ body, contentType: "json" as const }))),
  );
  logEvent({ event: "queue_send", queue: "order-imports", messages: messages.length, org_id: first?.envelope.orgId, request_id: first?.envelope.requestId, import_id: first?.import_id });
}

/** The real dependencies: D1 for memberships, and the step 7 tenant router for Neon. */
export function importDeps(): ImportDeps {
  return {
    members: d1MembershipStore(env.AUTH_DB),
    async withCompany(envelope, fn) {
      // The company comes ONLY from the message's envelope. Its tier decides
      // which database the batch is written to, exactly like a tool call.
      const placement = await neonTenantDirectory().placementOf(envelope.orgId);
      return forTenant({ orgId: envelope.orgId, ...placement, requestId: envelope.requestId }, fn);
    },
    log: (line) => console.log(line),
    // Step 20: when did this import start (its own company's database), and did
    // the plan go down since (the SHARED database, where billing rows live)?
    async planStopped(envelope, importId) {
      const placement = await neonTenantDirectory().placementOf(envelope.orgId);
      const startedAt = await forTenant({ orgId: envelope.orgId, ...placement, requestId: envelope.requestId }, (db) => importStartedAt(db, envelope.orgId, importId), { readOnly: true });
      if (!startedAt) return null;
      return forTenant(billingRoute(envelope), (db) => planStoppedSince(db, envelope.orgId, startedAt), { readOnly: true });
    },
  };
}

/** Seconds to wait before a retry: longer each attempt (30, 60, 120 ...), at most 5 minutes. Neon may be waking up. */
export function retryDelay(attempts: number): number {
  return Math.min(300, 30 * 2 ** Math.max(0, attempts - 1));
}

/**
 * Handles one delivery of the order-imports queue or its dead-letter queue.
 * Each message is acked or retried ON ITS OWN, so one failing batch never
 * makes the other batches in the delivery run again.
 */
export async function consumeImportBatch(batch: MessageBatch<unknown>, deps: ImportDeps = importDeps()): Promise<void> {
  const deadLetter = batch.queue.endsWith(DEAD_LETTER_SUFFIX);
  for (const message of batch.messages) {
    let verdict: MessageVerdict;
    try {
      verdict = deadLetter ? await handleDeadLetter(message.body, message.attempts, deps) : await handleImportMessage(message.body, deps);
    } catch (error) {
      // An unexpected error (database or auth store unreachable, a timeout):
      // try this message again later. Only the error's code or name is
      // logged, never its message, which could quote row values.
      const code = (error as { code?: unknown }).code;
      // The log line starts with org:<orgId>:req:<requestId>: when the body has a valid envelope.
      const parsed = importMessageSchema.safeParse(message.body);
      const prefix = parsed.success ? `${logPrefix(parsed.data.envelope)}import:${parsed.data.import_id}:` : "";
      console.error(`[${prefix}imports${deadLetter ? "-dlq" : ""}] batch will be retried`, { code: typeof code === "string" ? code : (error as Error).name, attempts: message.attempts });
      verdict = "retry";
    }
    if (verdict === "ack") message.ack();
    else message.retry({ delaySeconds: retryDelay(message.attempts) });
  }
}
