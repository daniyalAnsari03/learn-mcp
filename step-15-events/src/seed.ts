// Copies the demo company's sample sales into another company, so a newly
// signed-in user has data to ask about. Used by `npm run seed` and by tests.
// Never called by a tool.
//
// Step 6: every business table has FORCED row-level security, so this script
// sets the company the same way the Worker does: set_config('app.tenant_id',
// ..., true) inside the transaction. It reads the demo rows while the demo
// company is set, then switches the setting to the target company and writes
// the copies, so each statement only ever touches ONE company's rows.
// (The owner role on Neon also has BYPASSRLS; we still set the company, so
// the script keeps working if it ever runs as a role without that bypass.)

import type { Queryable } from "./db";
// ".ts" on purpose: `npm run seed` runs this file in plain Node, which needs the full name.
import { assertSafeId } from "./tenant.ts";

/** The company that owns the sample data loaded by migration 0001. */
export const DEMO_ORG_ID = "stockroom-demo";

// Copied in this order so every foreign key finds its parent row.
const TABLES = [
  { table: "staging.flat_sales", columns: "order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity" },
  { table: "staging.sales_1nf", columns: "order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity" },
  { table: "categories", columns: "category_id, name" },
  { table: "customers", columns: "customer_id, name, email, city" },
  { table: "products", columns: "product_id, name, list_price, category_id, description, description_embedding, embedding_model" },
  { table: "orders", columns: "order_id, order_date, customer_id" },
  { table: "order_items", columns: "order_id, product_id, quantity, unit_price" },
] as const;

const setTenant = (db: Queryable, orgId: string) => db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);

export async function copyDemoSales(db: Queryable, targetOrgId: string): Promise<{ orders: number; lines: number }> {
  const target = assertSafeId("orgId", targetOrgId);
  if (target === DEMO_ORG_ID) throw new Error("That is the demo company itself.");
  await db.query("BEGIN");
  try {
    await setTenant(db, target);
    const existing = await db.query("SELECT 1 FROM orders WHERE org_id = $1 LIMIT 1", [target]);
    if (existing.rows.length > 0) throw new Error(`Company ${target} already has sales data, so nothing was copied.`);

    // 1. Read: the demo company's rows, as JSON, while the DEMO company is set.
    await setTenant(db, DEMO_ORG_ID);
    const copies: { table: string; columns: string; json: string }[] = [];
    for (const { table, columns } of TABLES) {
      const order = table === "staging.flat_sales" ? " ORDER BY row_no" : "";
      const { rows } = await db.query(
        `SELECT coalesce(json_agg(t), '[]'::json)::text AS json FROM (SELECT ${columns} FROM ${table} WHERE org_id = $1${order}) AS t`,
        [DEMO_ORG_ID],
      );
      copies.push({ table, columns, json: rows[0].json as string });
    }

    // 2. Write: the same rows for the TARGET company, while the target is set.
    // Same ids as the demo company: the keys include org_id, so they never clash.
    await setTenant(db, target);
    const counts: Record<string, number> = {};
    for (const { table, columns, json } of copies) {
      const result = await db.query(
        `INSERT INTO ${table} (org_id, ${columns}) SELECT $1, ${columns} FROM json_populate_recordset(NULL::${table}, $2::json)`,
        [target, json],
      );
      counts[table] = result.rowCount ?? 0;
    }
    await db.query("COMMIT");
    return { orders: counts.orders ?? 0, lines: counts.order_items ?? 0 };
  } catch (error) {
    await db.query("ROLLBACK");
    throw error;
  }
}
