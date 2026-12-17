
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
import { envelopeOf, tenantKey, tenantObjectName } from "./tenant";
import { applyStripeEvent, BillingError, verifyStripeSignature, type Prices, type StripeApi } from "./billing";
import { billingCompanyFor, billingRoute, forTenant, type Queryable } from "./db";
import { companyUsageFor } from "./user-state-do";
import { errorType, logEvent } from "./observability";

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

// ---------------------------------------------------------------- step 20: billing at the edge
// The Stripe keys are read from env ONLY here (like CONFIRM_STATE_KEY, rule R4),
// and handed to the plain billing module as values.

/** Test mode only in this bootcamp: a live key is refused, so no real card is ever charged. */
function stripeKey(): string | null {
  const key = env.STRIPE_SECRET_KEY;
  return typeof key === "string" && /^sk_test_[A-Za-z0-9]{10,250}$/.test(key) ? key : null;
}

/** The configured price ids of the paid plans, or null when upgrades are not set up. */
function stripePrices(): Prices | null {
  const pro = env.STRIPE_PRICE_PRO;
  const team = env.STRIPE_PRICE_TEAM;
  const ok = (p: unknown) => typeof p === "string" && /^price_[A-Za-z0-9]{1,250}$/.test(p);
  return ok(pro) && ok(team) ? { pro, team } : null;
}


/** The real Stripe API, through fetch (form-encoded, as Stripe's REST API expects). */
const stripeApi: StripeApi = {
  async createCheckoutSession({ price, customer, successUrl, cancelUrl, reference }) {
    const key = stripeKey();
    if (!key) throw new BillingError("Upgrades are not set up on this server yet (no Stripe test key). Nothing was changed.");
    const form = new URLSearchParams({
      mode: "subscription",
      "line_items[0][price]": price,
      "line_items[0][quantity]": "1",
      success_url: successUrl,
      cancel_url: cancelUrl,
      client_reference_id: reference,
    });
    if (customer) form.set("customer", customer);
    const response = await fetch("https://api.stripe.com/v1/checkout/sessions", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
      body: form,
    });
    // Never log Stripe's body: only the status.
    if (!response.ok) throw new BillingError(`Stripe could not create a checkout page (HTTP ${response.status}). Nothing was changed. Try again in a moment.`);
    const body = (await response.json()) as { id?: unknown; url?: unknown };
    if (typeof body.id !== "string" || typeof body.url !== "string") throw new BillingError("Stripe returned an unexpected answer. Nothing was changed.");
    return { id: body.id, url: body.url };
  },
};

/** What the server and the /billing/upgrade page need to start a checkout for a company. */
export function checkoutDeps(orgId: string, requestId?: string) {
  return {
    stripe: stripeApi,
    prices: stripePrices(),
    baseUrl: baseUrl(env),
    withBilling: <T>(fn: (db: Queryable) => Promise<T>) => forTenant(billingRoute({ orgId, requestId }), fn),
  };
}

/** The company's usage object, named org:<orgId> from a verified company id. */
export function usageOf(orgId: string) {
  return companyUsageFor(workerExports.CompanyUsage, { orgId });
}

/**
 * POST /stripe/webhook. Verifies Stripe's signature over the RAW body, then
 * applies the event (billing.ts). Answers 400 for a bad signature (Stripe
 * shows it as a failure) and 200 once the event is handled or knowingly
 * ignored. A database failure answers 500, so Stripe delivers it again.
 */
export async function stripeWebhook(request: Request): Promise<Response> {
  const secret = env.STRIPE_WEBHOOK_SECRET;
  const body = await request.text();
  if (typeof secret !== "string" || !(await verifyStripeSignature(body, request.headers.get("stripe-signature"), secret, Math.floor(Date.now() / 1000)))) {
    return new Response("Invalid signature", { status: 400 });
  }
  let event: unknown;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  try {
    const outcome = await applyStripeEvent(event, {
      lookup: (ref) => billingCompanyFor(ref),
      withCompany: (orgId, fn) => forTenant(billingRoute({ orgId }), fn),
      prices: stripePrices(),
    });
    if (outcome.status === "applied") {
      // The plan cache must not keep the old plan for its full minute.
      await env.TENANT_CACHE.delete(tenantKey({ orgId: outcome.orgId }, "plan")).catch(() => {});
    }
    logEvent({ event: "stripe_webhook", org_id: outcome.orgId, outcome: outcome.status }, "info");
    return new Response("ok", { status: 200 });
  } catch (error) {
    logEvent({ event: "stripe_webhook", outcome: "error", error_type: errorType(error) }, "error");
    return new Response("Try again", { status: 500 });
  }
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
      // Step 20: plans, usage and upgrades for THIS company (from the tenant context).
      billing: {
        usage: () => usageOf(tenant.orgId),
        checkout: checkoutDeps(tenant.orgId, tenant.requestId),

      },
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
