// Copies the demo company's sample sales into another company, so a newly
// signed-in user has data to ask about. Used by `npm run seed` and by tests.
// Never called by a tool: tools are read-only.

import type { Queryable } from "./db";
// ".ts" on purpose: `npm run seed` runs this file in plain Node, which needs the full name.
import { assertSafeId } from "./tenant.ts";

/** The company that owns the sample data loaded by migration 0001. */
export const DEMO_ORG_ID = "stockroom-demo";

export async function copyDemoSales(db: Queryable, targetOrgId: string): Promise<{ orders: number; lines: number }> {
  const target = assertSafeId("orgId", targetOrgId);
  if (target === DEMO_ORG_ID) throw new Error("That is the demo company itself.");
  const params = [DEMO_ORG_ID, target];
  await db.query("BEGIN");
  try {
    const existing = await db.query("SELECT 1 FROM orders WHERE org_id = $1 LIMIT 1", [target]);
    if (existing.rows.length > 0) throw new Error(`Company ${target} already has sales data, so nothing was copied.`);
    // Same ids as the demo company: the keys include org_id, so they never clash.
    await db.query(
      `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       SELECT $2, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
       FROM staging.flat_sales WHERE org_id = $1 ORDER BY row_no`,
      params,
    );
    await db.query(
      `INSERT INTO staging.sales_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       SELECT $2, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity
       FROM staging.sales_1nf WHERE org_id = $1`,
      params,
    );
    await db.query("INSERT INTO categories (org_id, category_id, name) SELECT $2, category_id, name FROM categories WHERE org_id = $1", params);
    await db.query("INSERT INTO customers (org_id, customer_id, name, email, city) SELECT $2, customer_id, name, email, city FROM customers WHERE org_id = $1", params);
    await db.query(
      "INSERT INTO products (org_id, product_id, name, list_price, category_id) SELECT $2, product_id, name, list_price, category_id FROM products WHERE org_id = $1",
      params,
    );
    const orders = await db.query("INSERT INTO orders (org_id, order_id, order_date, customer_id) SELECT $2, order_id, order_date, customer_id FROM orders WHERE org_id = $1", params);
    const lines = await db.query(
      "INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) SELECT $2, order_id, product_id, quantity, unit_price FROM order_items WHERE org_id = $1",
      params,
    );
    await db.query("COMMIT");
    return { orders: orders.rowCount ?? 0, lines: lines.rowCount ?? 0 };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
