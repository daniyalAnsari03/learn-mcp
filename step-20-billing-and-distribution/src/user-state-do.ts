// The UserState Durable Object: the Cloudflare edge for user-state.ts.
//
// ONE object per signed-in user. Its name is org:<orgId>:user:<userId>, built
// by tenantObjectName() from the tenant context that mcp-route.ts resolved from
// the VERIFIED token. No tool input is ever part of the name, so a tool call
// cannot reach another user's draft or use up another user's rate limit, and
// the same user id in two companies gets two different objects.
//
// The /mcp handler stays stateless (createMcpHandler builds a fresh server per
// request). This object is NOT an MCP session like the old McpAgent pattern:
// it holds application state for one user, behind their verified identity.

import { DurableObject } from "cloudflare:workers";
import { tenantObjectName, type TenantContext } from "./tenant";
import {
  changeDraft,
  clearDraft,
  expireDraft,
  finishSubmit,
  readDraft,
  reserveSubmit,
  takeWriteSlot,
  type DraftChange,
  type UserStateApi,
} from "./user-state";
import { markNonceUsed } from "./confirm";
import { claimDeliveries, finishDelivery, listSubscriptions, subscribe, unsubscribe } from "./event-subscriptions";
import { readUsage, refundUnits, takeUnits, type UsageApi } from "./billing";

export class UserState extends DurableObject<Env> {
  // Storage is SQLite-backed (new_sqlite_classes in cloudflare.config.ts), used here
  // through its key-value API. Nothing is kept in class fields between calls.

  checkWriteLimit() {
    return takeWriteSlot(this.ctx.storage, Date.now());
  }

  getDraft() {
    return readDraft(this.ctx.storage);
  }

  changeDraft(change: DraftChange) {
    return changeDraft(this.ctx.storage, change, Date.now());
  }

  clearDraft() {
    return clearDraft(this.ctx.storage);
  }

  reserveSubmit() {
    return reserveSubmit(this.ctx.storage);
  }

  finishSubmit(draftId: string, orderId: string) {
    return finishSubmit(this.ctx.storage, draftId, orderId);
  }

  // Step 15: this user's webhook subscriptions and delivery ledger.
  subscribeEvents(input: { name: string; url: string; secret: string; ttlMs: number | null; startCursor: string }) {
    return subscribe(this.ctx.storage, input, Date.now());
  }

  unsubscribeEvents(name: string, url: string) {
    return unsubscribe(this.ctx.storage, name, url, Date.now());
  }

  listEventSubscriptions() {
    return listSubscriptions(this.ctx.storage, Date.now());
  }

  claimDeliveries(event: { eventId: string; name: string; cursor: string }) {
    return claimDeliveries(this.ctx.storage, event, Date.now());
  }

  finishDelivery(claim: { eventId: string; subscriptionId: string; token: string }, outcome: { ok: boolean; final?: boolean }) {
    return finishDelivery(this.ctx.storage, claim, outcome, Date.now());
  }

  // Step 16: each confirmation (elicitation or two-call token) works ONCE.
  useConfirmation(nonce: string, expiresAt: number) {
    return markNonceUsed(this.ctx.storage, nonce, expiresAt, Date.now());
  }

  /** Fires one day after the draft's last change (set in user-state.ts). */
  async alarm() {
    const result = await expireDraft(this.ctx.storage, Date.now());
    // The object's name is not readable here, and we log no ids or contents.
    console.log(`[user-state] alarm: ${result}`);
  }
}

/**
 * Step 20: the CompanyUsage Durable Object, ONE per company, named org:<orgId>
 * by tenantObjectName(ctx, "company") from the verified tenant context. It
 * counts the company's units for each month. A Durable Object handles one call
 * at a time, so the check-and-count in takeUnits can never let two calls take
 * the same last unit. Never named from tool input, so one company's usage
 * never counts against another's.
 */
export class CompanyUsage extends DurableObject<Env> {
  takeUnits(month: string, units: number, limit: number) {
    return takeUnits(this.ctx.storage, month, units, limit);
  }

  refundUnits(month: string, units: number) {
    return refundUnits(this.ctx.storage, month, units);
  }

  readUsage(month: string) {
    return readUsage(this.ctx.storage, month);
  }
}

/** The company's own usage object. The name comes from the verified tenant context only. */
export function companyUsageFor(namespace: DurableObjectNamespace<CompanyUsage>, ctx: Pick<TenantContext, "orgId">): UsageApi {
  return namespace.getByName(tenantObjectName(ctx, "company")) as unknown as UsageApi;
}

/**
 * The signed-in user's own UserState object. The ONLY way the server reaches
 * one: the name comes from the verified tenant context, never from tool input.
 */
export function userStateFor(namespace: DurableObjectNamespace<UserState>, ctx: Pick<TenantContext, "orgId" | "userId">): UserStateApi {
  // The stub's RPC methods have the same names and results as UserStateApi;
  // TypeScript's generated RPC types are wider, hence the cast.
  return namespace.getByName(tenantObjectName(ctx)) as unknown as UserStateApi;
}
