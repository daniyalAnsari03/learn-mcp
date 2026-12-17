// Step 11: the Neon side of the draft-order tools. Plain TypeScript, like
// orders.ts: it gets something to run SQL on and the company from the
// verified token. The draft itself lives in the user's UserState Durable
// Object (user-state.ts); here we only look up names and prices for showing
// it, and save it as an order with the existing create_order logic.

import { z } from "zod";
import type { Queryable } from "./db";
import type { EventActor } from "./events";
import { createOrder, createOrderOutput, getOrder, OrderInputError, type CreatedOrder } from "./orders";
import { assertSafeId } from "./tenant";
import { DRAFT_TTL_MS, MAX_DRAFT_LINES, MAX_QUANTITY, type Draft } from "./user-state";

const money = (n: number) => Math.round(n * 100) / 100;

// ---------------------------------------------------------------- inputs

const productLine = z.object({
  product_id: z.number().int().positive().max(2_147_483_647).describe("product_id from get_sales_summary grouped by product, or from find_products."),
  quantity: z.number().int().min(1).max(MAX_QUANTITY).describe(`Units to ADD to this product's line, 1 to ${MAX_QUANTITY}.`),
});

export const addToDraftInput = z
  .object({
    customer_id: z.number().int().positive().max(2_147_483_647).optional().describe("Set (or change) the customer of the draft: customer_id from get_sales_summary grouped by customer."),
    items: z
      .array(productLine)
      .min(1)
      .max(MAX_DRAFT_LINES)
      .optional()
      .describe("Products to add. If a product is already in the draft, the quantity is ADDED to it."),
    remove_product_ids: z.array(z.number().int().positive().max(2_147_483_647)).min(1).max(MAX_DRAFT_LINES).optional().describe("Products to take out of the draft completely."),
  })
  .refine((i) => i.customer_id !== undefined || i.items !== undefined || i.remove_product_ids !== undefined, {
    message: "Pass at least one of customer_id, items or remove_product_ids.",
  });
export type AddToDraftInput = z.output<typeof addToDraftInput>;

/** Several lines for one product in one call are added together. */
export function mergeLines(items: { product_id: number; quantity: number }[] = []): { product_id: number; quantity: number }[] {
  const merged = new Map<number, number>();
  for (const i of items) merged.set(i.product_id, (merged.get(i.product_id) ?? 0) + i.quantity);
  return [...merged].map(([product_id, quantity]) => ({ product_id, quantity }));
}

// ---------------------------------------------------------------- the view

export const draftViewOutput = z.object({
  empty: z.boolean().describe("true when there is no draft (nothing added yet, cleared, or submitted)."),
  customer: z.object({ customer_id: z.number(), name: z.string().nullable(), city: z.string().nullable() }).nullable(),
  lines: z.array(
    z.object({
      product_id: z.number(),
      product: z.string().nullable().describe("null when this id is not one of the company's products."),
      quantity: z.number(),
      unit_price: z.number().nullable().describe("Today's catalog price; the order copies the price at the moment it is submitted."),
      amount: z.number().nullable(),
    }),
  ),
  estimated_total: z.number(),
  problems: z.array(z.string()).describe("What must be fixed before submit_draft can save it. Empty means ready."),
  last_changed: z.string().nullable(),
  expires_at: z.string().nullable().describe("A draft nobody changes for 24 hours is cleared automatically at this time."),
});
export type DraftView = z.output<typeof draftViewOutput>;

const EMPTY_VIEW: DraftView = { empty: true, customer: null, lines: [], estimated_total: 0, problems: [], last_changed: null, expires_at: null };

/**
 * Turns the stored draft (ids and quantities) into something the user can
 * read, with names and today's prices from THIS company's catalog only
 * (org_id = $1 and row-level security). An id that is not the company's shows
 * as unknown, with the same words whether it does not exist or is another
 * company's, so the view never reveals another company's rows.
 */
export async function describeDraft(db: Queryable, orgId: string, draft: Draft | null): Promise<DraftView> {
  if (!draft || (draft.items.length === 0 && draft.customer_id === null)) return EMPTY_VIEW;
  const company = assertSafeId("orgId", orgId);
  const problems: string[] = [];

  let customer: DraftView["customer"] = null;
  if (draft.customer_id !== null) {
    const row = (await db.query("SELECT name, city FROM customers WHERE org_id = $1 AND customer_id = $2", [company, draft.customer_id])).rows[0] as
      | { name: string; city: string }
      | undefined;
    customer = { customer_id: draft.customer_id, name: row?.name ?? null, city: row?.city ?? null };
    if (!row) problems.push(`Customer ${draft.customer_id} was not found. Use get_sales_summary with group_by customer to see customer ids, then add_to_draft with the right customer_id.`);
  } else {
    problems.push("No customer yet: call add_to_draft with customer_id.");
  }

  const ids = draft.items.map((i) => i.product_id);
  const products = (
    await db.query("SELECT product_id, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])", [company, ids])
  ).rows as { product_id: number; name: string; list_price: number }[];
  const lines = draft.items.map((i) => {
    const p = products.find((x) => x.product_id === i.product_id);
    if (!p) problems.push(`Product ${i.product_id} was not found. Remove it with add_to_draft remove_product_ids, then add the right product.`);
    return { product_id: i.product_id, product: p?.name ?? null, quantity: i.quantity, unit_price: p?.list_price ?? null, amount: p ? money(p.list_price * i.quantity) : null };
  });
  if (lines.length === 0) problems.push("No products yet: call add_to_draft with items.");

  return {
    empty: false,
    customer,
    lines,
    estimated_total: money(lines.reduce((a, l) => a + (l.amount ?? 0), 0)),
    problems,
    last_changed: new Date(draft.updated_at).toISOString(),
    expires_at: new Date(draft.updated_at + DRAFT_TTL_MS).toISOString(),
  };
}

export function draftAsText(v: DraftView): string {
  if (v.empty) return "Your draft order is empty.";
  const who = v.customer ? `${v.customer.name ?? "unknown customer"} (id ${v.customer.customer_id})` : "no customer yet";
  const lines = v.lines.map((l) => `- ${l.product ?? "unknown product"} (id ${l.product_id}) x ${l.quantity}${l.unit_price === null ? "" : ` @ ${l.unit_price} = ${l.amount}`}`);
  const todo = v.problems.length ? `\nBefore submitting: ${v.problems.join(" ")}` : "\nReady to submit with submit_draft (confirm with the user first).";
  return `Draft order for ${who}. Estimated total ${v.estimated_total}.\n${lines.join("\n")}${todo}\nCleared automatically if unchanged until ${v.expires_at}.`;
}

// ---------------------------------------------------------------- submit

export const submitDraftOutput = z.object({
  order: createOrderOutput,
  already_submitted: z.boolean().describe("true when this draft had already been saved by an earlier attempt; no second order was created."),
});
export type SubmitDraftResult = z.output<typeof submitDraftOutput>;

/**
 * Saves the draft as ONE order with the id reserved for this draft. MUST run
 * inside forTenant's read-write transaction. If an earlier attempt already
 * saved that order (for example the network failed before the draft could be
 * cleared), it returns that order instead of creating a second one.
 */
export async function saveDraftAsOrder(db: Queryable, orgId: string, draft: Draft, orderId: string, now = new Date(), actor: EventActor = null): Promise<SubmitDraftResult> {
  const company = assertSafeId("orgId", orgId);
  const existing = await db.query("SELECT 1 FROM orders WHERE org_id = $1 AND order_id = $2", [company, orderId]);
  if (existing.rows.length > 0) return { order: await getOrder(db, company, orderId), already_submitted: true };
  if (draft.customer_id === null) throw new OrderInputError("Your draft has no customer yet. Call add_to_draft with customer_id, then submit again.");
  // The SAME function create_order uses: same checks, prices copied from the catalog, all lines or none.
  const order: CreatedOrder = await createOrder(db, company, { customer_id: draft.customer_id, items: draft.items }, now, orderId, actor);
  return { order, already_submitted: false };
}

export function submittedAsText(r: SubmitDraftResult, draftCleared: boolean): string {
  const o = r.order;
  const head = r.already_submitted ? `This draft was already saved as order ${o.order_id}; no second order was created.` : `Created order ${o.order_id} from your draft.`;
  const lines = o.lines.map((l) => `- ${l.product} x ${l.quantity} @ ${l.unit_price} = ${l.amount}`);
  return `${head} ${o.order_date}, ${o.customer.name} (${o.customer.city}). Total ${o.total}. ${draftCleared ? "The draft is now empty." : "The draft could not be cleared yet; submitting it again is safe and creates no second order."}\n${lines.join("\n")}`;
}
