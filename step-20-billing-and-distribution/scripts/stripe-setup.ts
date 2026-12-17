// npm run stripe:setup -- <deployed base URL, e.g. https://learn-mcp-step-20.YOUR-SUBDOMAIN.workers.dev>
//
// Step 20, prompt 3: creates in Stripe TEST MODE (a sandbox) everything the
// server needs, and is safe to run again (it finds what already exists):
//   - two products and monthly prices, Pro ($19) and Team ($49), found again
//     by their lookup keys stockroom_pro_monthly / stockroom_team_monthly;
//   - one webhook endpoint at <base>/stripe/webhook for the three events the
//     server handles.
// It reads STRIPE_SECRET_KEY from the git-ignored .dev.vars and refuses any
// key that is not sk_test_. When it creates the webhook endpoint, Stripe shows
// the endpoint's signing secret (whsec_...) only once: the script writes it
// straight into .dev.vars as STRIPE_WEBHOOK_SECRET and NEVER prints it.
// It prints only the two price ids, which are not secret.
import { readFileSync, writeFileSync } from "node:fs";
import { readDevVar } from "./migrate-lib.ts";

const base = process.argv[2]?.replace(/\/+$/, "");
if (!base || !/^https:\/\/[a-z0-9.-]+$/.test(base)) {
  console.error("Usage: npm run stripe:setup -- https://learn-mcp-step-20.YOUR-SUBDOMAIN.workers.dev");
  process.exit(1);
}
const key = readDevVar("STRIPE_SECRET_KEY");
if (!key || !key.startsWith("sk_test_")) {
  console.error("STRIPE_SECRET_KEY in .dev.vars must be a TEST-mode key (sk_test_...). Nothing was created.");
  process.exit(1);
}

async function stripe(method: "GET" | "POST", path: string, form?: Record<string, string>): Promise<Record<string, unknown>> {
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: form ? new URLSearchParams(form) : undefined,
  });
  const body = (await response.json()) as Record<string, unknown>;
  if (!response.ok) {
    const message = (body.error as { message?: string } | undefined)?.message ?? "unknown error";
    throw new Error(`Stripe ${method} ${path.split("?")[0]} failed (HTTP ${response.status}): ${message}`);
  }
  return body;
}

const plans = [
  { plan: "PRO", name: "Stockroom sales assistant: Pro", cents: "1900", lookup: "stockroom_pro_monthly" },
  { plan: "TEAM", name: "Stockroom sales assistant: Team", cents: "4900", lookup: "stockroom_team_monthly" },
];

const prices: Record<string, string> = {};
for (const p of plans) {
  const found = (await stripe("GET", `prices?lookup_keys[]=${p.lookup}&active=true`)).data as { id: string }[];
  if (found[0]) {
    prices[p.plan] = found[0].id;
    continue;
  }
  const product = await stripe("POST", "products", { name: p.name });
  const price = await stripe("POST", "prices", {
    product: String(product.id),
    currency: "usd",
    unit_amount: p.cents,
    "recurring[interval]": "month",
    lookup_key: p.lookup,
  });
  prices[p.plan] = String(price.id);
}

const url = `${base}/stripe/webhook`;
const endpoints = (await stripe("GET", "webhook_endpoints?limit=100")).data as { id: string; url: string }[];
let webhookNote = "The webhook endpoint already exists; STRIPE_WEBHOOK_SECRET in .dev.vars was not changed.";
if (!endpoints.some((e) => e.url === url)) {
  const created = await stripe("POST", "webhook_endpoints", {
    url,
    "enabled_events[0]": "checkout.session.completed",
    "enabled_events[1]": "customer.subscription.updated",
    "enabled_events[2]": "customer.subscription.deleted",
    description: "learn-mcp step 20",
  });
  const secret = String(created.secret ?? "");
  if (!secret.startsWith("whsec_")) throw new Error("Stripe did not return a signing secret. Delete the endpoint in the Stripe dashboard and run this again.");
  const lines = readFileSync(".dev.vars", "utf8").split(/\r?\n/).filter((l) => !l.startsWith("STRIPE_WEBHOOK_SECRET="));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
  writeFileSync(".dev.vars", [...lines, `STRIPE_WEBHOOK_SECRET=${secret}`, ""].join("\n"));
  webhookNote = "Created the webhook endpoint and wrote its signing secret into .dev.vars as STRIPE_WEBHOOK_SECRET (not printed).";
}

console.log(`Prices (test mode):\n  STRIPE_PRICE_PRO  = ${prices.PRO}\n  STRIPE_PRICE_TEAM = ${prices.TEAM}`);
console.log(`Webhook: ${url}\n${webhookNote}`);
console.log("Next: put the two price ids in cloudflare.config.ts, then run `npx cf workers secrets update STRIPE_SECRET_KEY` and `npx cf workers secrets update STRIPE_WEBHOOK_SECRET` yourself.");
