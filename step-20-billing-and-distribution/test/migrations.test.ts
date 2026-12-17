import { describe, expect, it } from "vitest";
import { DEMO_ORG_ID, copyDemoSales } from "../src/seed";
import { newUser, withDb } from "./helpers";

describe("migrations", () => {
  it("ran 0001 to 0017 once each, in order, on BOTH tenant databases (shared and dedicated)", async () => {
    const names = await withDb(async (db) => (await db.query("SELECT name FROM schema_migrations ORDER BY name")).rows.map((r) => r.name));
    expect(names).toEqual([
      "0001_flat_sales.sql",
      "0002_first_normal_form.sql",
      "0003_second_normal_form.sql",
      "0004_third_normal_form.sql",
      "0005_connector_role.sql",
      "0006_row_level_security.sql",
      "0007_tenants.sql",
      "0008_company_settings.sql",
      "0009_policy_search.sql",
      "0010_vector_indexes.sql",
      "0011_company_playbook.sql",
      "0012_order_imports.sql",
      "0013_sales_reports.sql",
      "0014_report_tasks.sql",
      "0015_events_outbox.sql",
      "0016_audit_log.sql",
      "0017_billing.sql",
    ]);
    const dedicated = await withDb(async (db) => (await db.query("SELECT name FROM schema_migrations ORDER BY name")).rows.map((r) => r.name), "dedicated");
    expect(dedicated).toEqual(names);
  });

  it("the normalized tables hold exactly the spreadsheet's facts for the demo company", async () => {
    const counts = await withDb(async (db) => {
      const q = async (sql: string) => Number((await db.query(sql, [DEMO_ORG_ID])).rows[0].n);
      return {
        orders: await q("SELECT count(*) AS n FROM orders WHERE org_id = $1"),
        flatOrders: await q("SELECT count(DISTINCT order_id) AS n FROM staging.flat_sales WHERE org_id = $1"),
        customers: await q("SELECT count(*) AS n FROM customers WHERE org_id = $1"),
        flatEmails: await q("SELECT count(DISTINCT customer_email) AS n FROM staging.flat_sales WHERE org_id = $1"),
        lines: await q("SELECT count(*) AS n FROM order_items WHERE org_id = $1"),
        lines1nf: await q("SELECT count(*) AS n FROM staging.sales_1nf WHERE org_id = $1"),
      };
    });
    expect(counts.orders).toBe(counts.flatOrders);
    expect(counts.customers).toBe(counts.flatEmails);
    expect(counts.lines).toBe(counts.lines1nf);
    expect(counts.lines).toBeGreaterThan(200);
  });
});

describe("constraints enforce the design", () => {
  // Each statement runs in its own transaction that is rolled back, so the
  // shared test database is never changed by these checks.
  const fails = (sql: string, params: unknown[]) =>
    withDb(async (db) => {
      await db.query("BEGIN");
      try {
        await db.query(sql, params);
        return "no error";
      } catch (error) {
        return (error as Error).message;
      } finally {
        await db.query("ROLLBACK");
      }
    });

  it("an order line cannot point at another company's product (org_id is in the foreign key)", async () => {
    const a = await newUser("a");
    await withDb((db) => copyDemoSales(db, a.orgId));
    // Product 999 does not exist in company a, so the line has nothing to point at.
    const msg = await fails("INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-1001', 999, 1, 10)", [a.orgId]);
    expect(msg).toMatch(/foreign key/);
    const crossCompany = await fails("INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ('company-without-customers', 'X-1', '2026-01-01', 1)", []);
    expect(crossCompany).toMatch(/foreign key/);
  });

  it("CHECK, NOT NULL and UNIQUE refuse bad rows", async () => {
    expect(await fails("UPDATE order_items SET quantity = 0 WHERE org_id = $1", [DEMO_ORG_ID])).toMatch(/check constraint/);
    expect(await fails("UPDATE order_items SET unit_price = -1 WHERE org_id = $1", [DEMO_ORG_ID])).toMatch(/check constraint/);
    expect(await fails("UPDATE customers SET city = NULL WHERE org_id = $1", [DEMO_ORG_ID])).toMatch(/null value/);
    expect(
      await fails("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 999, 'Copy', 'ayesha.traders@example.com', 'Karachi')", [DEMO_ORG_ID]),
    ).toMatch(/duplicate key/);
    expect(await fails("INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 998, 'X', 'not-an-email', 'Karachi')", [DEMO_ORG_ID])).toMatch(
      /check constraint/,
    );
  });

  it("the seed refuses to copy twice into the same company", async () => {
    const a = await newUser("a");
    await withDb((db) => copyDemoSales(db, a.orgId));
    await expect(withDb((db) => copyDemoSales(db, a.orgId))).rejects.toThrow(/already has sales data/);
  });
});
