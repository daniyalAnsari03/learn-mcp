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

export class UserState extends DurableObject<Env> {
  // Storage is SQLite-backed (new_sqlite_classes in wrangler.jsonc), used here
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

  /** Fires one day after the draft's last change (set in user-state.ts). */
  async alarm() {
    const result = await expireDraft(this.ctx.storage, Date.now());
    // The object's name is not readable here, and we log no ids or contents.
    console.log(`[user-state] alarm: ${result}`);
  }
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
