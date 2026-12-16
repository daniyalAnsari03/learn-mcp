
import { env, exports as workerExports } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { embedderFor } from "./ai";
import { baseUrl } from "./auth";
import { betterAuthAdminStore } from "./company-admin";
import { d1MembershipStore } from "./membership-d1";
import { createServer } from "./server";
import { tenantContextSchema, type TenantContext } from "./tenant";
import { userStateFor } from "./user-state-do";
import { sendImportMessages } from "./import-queue";
import type { ImportMessage } from "./imports";
import { reportRuns } from "./report-workflow";
import { sendDrainQuietly } from "./event-queue";
import { envelopeOf, tenantObjectName } from "./tenant";

/** Reads the tenant context that mcp-route.ts attached after verifying the token, and checks it again. */
function tenantFrom(extra: Record<string, unknown> | undefined): TenantContext {
  // This cannot fail if /mcp is only reached through mcp-route.ts, but if
  // someone wires it wrongly, refuse instead of serving without an identity.
  const parsed = tenantContextSchema.safeParse(extra?.tenant);
  if (!parsed.success) throw new Error("No valid verified tenant context on this request");
  return parsed.data;
}

// Created ONCE when the Worker starts. It keeps no notes or user data: it
// remembers the factory, and calls it to build a fresh server per request,
// for the user whose verified token came with that request.
//
// No list-changed notifications in step 4: a notification would be sent to
// every open stream on this handler, including other companies' users.
/** R4: the edge (index.ts) asks here whether the confirmation key is set; only this file reads it from env. */
export function confirmKeyConfigured(): boolean {
  return Boolean(env.CONFIRM_STATE_KEY);
}

export const handler = createMcpHandler((ctx) => {
  const tenant = tenantFrom(ctx.authInfo?.extra);
  const scopes = ctx.authInfo?.scopes ?? [];
  return createServer({
      tenant,
      members: d1MembershipStore(env.AUTH_DB),
      admin: betterAuthAdminStore(env),
      cache: env.TENANT_CACHE,
      embedder: embedderFor(env),
      baseUrl: baseUrl(env),
      // Step 11: the user's own Durable Object, named from THIS tenant context
      // (org:<orgId>:user:<userId>). Got lazily: read-only tools never touch it.
      userState: () => userStateFor(workerExports.UserState, tenant),
      // Step 12: the producer side of the order-imports queue.
      sendImport: (messages) => sendImportMessages(env.ORDER_IMPORTS as Queue<ImportMessage>, messages),
      // Step 13: starts, reads and approves sales-report Workflow runs.
      reports: reportRuns(env.SALES_REPORT),
      // Step 15: the producer side of the events queue, with THIS request's tenant envelope.
      sendDrain: () => sendDrainQuietly(envelopeOf(tenant)),
      webhookFetch: (input, init) => fetch(input, init),
      // Step 16: the token's scopes, the confirmation key, and the per-user call limit.
      scopes,
      confirmKey: env.CONFIRM_STATE_KEY,
      limitCall: async () => {
        try {
          // Keyed by the SAME tenant name as the user's Durable Object: org:<orgId>:user:<userId>.
          return (await env.TOOL_CALLS.limit({ key: tenantObjectName(tenant) })).success;
        } catch (error) {
          console.error("[handler] rate limiter unavailable", (error as Error).name);
          return false; // fail closed, like the write limit
        }
      },
    });
}, { route: "/mcp" });
