// show_order_form: the data the OrderForm widget needs, which is this
// company's customers and products to pick from. Plain TypeScript, like
// orders.ts: it gets something to run SQL on and the verified company.
// Both queries filter by org_id = $1, and row-level security hides other
// companies' rows even if a filter were forgotten.

import { z } from "zod";
import type { Queryable } from "./db";
import { assertSafeId } from "./tenant";

// Enough for a small distributor; keeps the widget payload small (a few KB).
export const FORM_LIST_MAX = 200;

export const orderFormInput = z.object({});

export const orderFormOutput = z.object({
  customers: z.array(z.object({ customer_id: z.number(), name: z.string(), city: z.string() })).describe(`This company's customers, by name (at most ${FORM_LIST_MAX}).`),
  products: z.array(z.object({ product_id: z.number(), name: z.string(), price: z.number().describe("Today's catalog price.") })).describe(`This company's products, by name (at most ${FORM_LIST_MAX}).`),
});
export type OrderFormChoices = z.output<typeof orderFormOutput>;

export async function orderFormChoices(db: Queryable, orgId: string): Promise<OrderFormChoices> {
  const company = assertSafeId("orgId", orgId);
  const customers = (
    await db.query("SELECT customer_id, name, city FROM customers WHERE org_id = $1 ORDER BY name, customer_id LIMIT $2", [company, FORM_LIST_MAX])
  ).rows as OrderFormChoices["customers"];
  const products = (
    await db.query("SELECT product_id, name, list_price::float8 AS price FROM products WHERE org_id = $1 ORDER BY name, product_id LIMIT $2", [company, FORM_LIST_MAX])
  ).rows as OrderFormChoices["products"];
  return { customers, products };
}

export function formAsText(c: OrderFormChoices): string {
  return (
    `Opened the order form with ${c.customers.length} customers and ${c.products.length} products. ` +
    "The user fills it in and presses Create order; the form calls create_order itself. " +
    "If the chat app shows no form, ask the user for the customer, products and quantities and call create_order."
  );
}
