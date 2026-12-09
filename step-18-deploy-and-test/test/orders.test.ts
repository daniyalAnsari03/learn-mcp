import { describe, expect, it } from "vitest";
import { forTenant, type Queryable } from "../src/db";
import { createOrder, decodeCursor, encodeCursor } from "../src/orders";
import { callTool, newUser, newUserWithSales, withDb, type TestUser } from "./helpers";

const tool = async (u: TestUser, name: string, args: Record<string, unknown>) => (await callTool(u, name, args)).result!;
const countOrders = (orgId: string) =>
  withDb(async (db) => Number((await db.query("SELECT count(*) AS n FROM orders WHERE org_id = $1", [orgId])).rows[0].n));

describe("list_orders", () => {
  it("pages through every order exactly once, newest first, with a cursor", async () => {
    const u = await newUserWithSales("pager");
    const total = await countOrders(u.orgId);
    const seen: string[] = [];
    let cursor: string | undefined;
    let pages = 0;
    do {
      const r = await tool(u, "list_orders", { page_size: 25, ...(cursor ? { cursor } : {}) });
      expect(r.isError, r.content?.[0]?.text).toBeUndefined();
      const page = r.structuredContent;
      expect(page.orders.length).toBeLessThanOrEqual(25);
      expect(page.matching.orders).toBe(total);
      seen.push(...page.orders.map((o: { order_date: string; order_id: string }) => `${o.order_date} ${o.order_id}`));
      cursor = page.next_cursor ?? undefined;
      pages++;
    } while (cursor && pages < 20);
    expect(seen).toHaveLength(total);
    expect(new Set(seen).size).toBe(total); // no order twice
    expect([...seen].sort().reverse()).toEqual(seen); // newest first
    expect(pages).toBe(Math.ceil(total / 25));
  });

  it("filters by date range, customer and product, and the text stays short", async () => {
    const u = await newUserWithSales("filter");
    const nov = (await tool(u, "list_orders", { from: "2026-11-01", to: "2026-11-30", page_size: 50 })).structuredContent;
    expect(nov.orders.length).toBeGreaterThan(0);
    for (const o of nov.orders) expect(o.order_date >= "2026-11-01" && o.order_date <= "2026-11-30").toBe(true);

    const ayesha = await tool(u, "list_orders", { customer: "AYESHA" });
    expect(ayesha.structuredContent.orders.every((o: { customer: string }) => o.customer === "Ayesha Traders")).toBe(true);
    expect(ayesha.content![0]!.text.length).toBeLessThan(4000);

    const rice = (await tool(u, "list_orders", { product: "basmati", page_size: 50 })).structuredContent;
    expect(rice.matching.orders).toBeGreaterThan(0);
    expect(rice.matching.orders).toBeLessThan(nov.matching.orders + 200);
  });

  it("treats % and _ in a filter as plain text, not as wildcards", async () => {
    const u = await newUserWithSales("wild");
    expect((await tool(u, "list_orders", { customer: "%" })).structuredContent.matching.orders).toBe(0);
    expect((await tool(u, "list_orders", { product: "_" })).structuredContent.matching.orders).toBe(0);
  });

  it("refuses a bad cursor or a bad date range with a clear, recoverable error", async () => {
    const u = await newUserWithSales("bad");
    const bad = await tool(u, "list_orders", { cursor: "not-a-cursor" });
    expect(bad.isError).toBe(true);
    expect(bad.content![0]!.text).toContain("cursor");
    const range = await tool(u, "list_orders", { from: "2026-12-01", to: "2026-01-01" });
    expect(range.isError).toBe(true);
    const tooBig = await tool(u, "list_orders", { page_size: 500 });
    expect(tooBig.isError).toBe(true);
  });

  it("a cursor round-trips and is checked strictly", () => {
    const c = { d: "2026-11-30", id: "SO-1123" };
    expect(decodeCursor(encodeCursor(c))).toEqual(c);
    expect(decodeCursor(encodeCursor({ d: "2026-13-40", id: "x" }))).toBeNull();
    expect(decodeCursor(btoa(JSON.stringify({ ...c, org: "other" })))).toBeNull();
  });

  it("an empty company gets an empty page and a plain message", async () => {
    const u = await newUser("empty");
    const r = await tool(u, "list_orders", {});
    expect(r.structuredContent).toEqual({ orders: [], next_cursor: null, matching: { orders: 0, revenue: 0 } });
    expect(r.content![0]!.text).toContain("No orders");
  });
});

describe("get_sales_summary", () => {
  it("monthly totals match answer_business_question's monthly_revenue (same order lines)", async () => {
    const u = await newUserWithSales("summary");
    const s = (await tool(u, "get_sales_summary", { group_by: "month", limit: 50 })).structuredContent;
    const q = (await tool(u, "answer_business_question", { question: "monthly_revenue" })).structuredContent;
    const byMonth = Object.fromEntries(q.rows.map((r: { month: string; revenue: number }) => [r.month, r.revenue]));
    for (const g of s.groups) expect(g.revenue, g.key).toBe(byMonth[g.key]);
    const total = Math.round(q.rows.reduce((a: number, r: { revenue: number }) => a + r.revenue, 0) * 100) / 100;
    expect(s.totals.revenue).toBe(total);
  });

  it("product and customer groups carry ids, respect the limit and count what was left out", async () => {
    const u = await newUserWithSales("summary2");
    const s = (await tool(u, "get_sales_summary", { group_by: "product", limit: 3 })).structuredContent;
    expect(s.groups).toHaveLength(3);
    expect(s.groups[0].revenue).toBeGreaterThanOrEqual(s.groups[1].revenue);
    expect(typeof s.groups[0].id).toBe("number");
    expect(s.more_groups).toBeGreaterThan(0);
    const all = (await tool(u, "get_sales_summary", { group_by: "product", limit: 50 })).structuredContent;
    expect(all.totals).toEqual(s.totals); // totals cover every group, not only the ones returned
  });

  it("a date range narrows the totals", async () => {
    const u = await newUserWithSales("summary3");
    const all = (await tool(u, "get_sales_summary", { group_by: "customer" })).structuredContent;
    const nov = (await tool(u, "get_sales_summary", { group_by: "customer", from: "2026-11-01", to: "2026-11-30" })).structuredContent;
    expect(nov.totals.revenue).toBeGreaterThan(0);
    expect(nov.totals.revenue).toBeLessThan(all.totals.revenue);
  });
});

describe("create_order", () => {
  it("writes the order and its lines, copying today's catalog price into unit_price", async () => {
    const u = await newUserWithSales("writer");
    const before = await countOrders(u.orgId);
    const prices = await withDb(async (db) =>
      Object.fromEntries((await db.query("SELECT product_id, list_price::float8 AS p FROM products WHERE org_id = $1 AND product_id IN (1, 2)", [u.orgId])).rows.map((r) => [r.product_id, r.p])),
    );
    const r = await tool(u, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 3 }, { product_id: 2, quantity: 1 }] });
    expect(r.isError, r.content?.[0]?.text).toBeUndefined();
    const o = r.structuredContent;
    expect(o.order_id).toMatch(/^SO-W[0-9A-F]{9}$/);
    expect(o.lines.map((l: { unit_price: number }) => l.unit_price)).toEqual([prices[1], prices[2]]);
    expect(o.total).toBe(Math.round((3 * prices[1] + prices[2]) * 100) / 100);
    expect(await countOrders(u.orgId)).toBe(before + 1);
    const stored = await withDb(async (db) => (await db.query("SELECT count(*)::int AS n FROM order_items WHERE org_id = $1 AND order_id = $2", [u.orgId, o.order_id])).rows[0].n);
    expect(stored).toBe(2);
    // It shows up first in list_orders (today is the newest date).
    const page = (await tool(u, "list_orders", { page_size: 5 })).structuredContent;
    expect(page.orders.map((x: { order_id: string }) => x.order_id)).toContain(o.order_id);
  });

  it("refuses bad input with a clear, recoverable error and writes nothing", async () => {
    const u = await newUserWithSales("strict");
    const before = await countOrders(u.orgId);
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ customer_id: 1, items: [] }, /items|least/i],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 0 }] }, /quantity|>=|least/i],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1 }, { product_id: 1, quantity: 2 }] }, /once/],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1 }], order_date: "2999-01-01" }, /future/],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1 }], unit_price: 1 }, /./], // an extra field is ignored, not an error...
      [{ customer_id: 999_999, items: [{ product_id: 1, quantity: 1 }] }, /Customer 999999 was not found/],
      [{ customer_id: 1, items: [{ product_id: 1, quantity: 1 }, { product_id: 999_998, quantity: 1 }] }, /999998 were not found/],
    ];
    let created = 0;
    for (const [args, message] of cases) {
      const r = await tool(u, "create_order", args);
      if ("unit_price" in args) {
        // ...and the price still comes from the catalog, not from the input.
        expect(r.isError).toBeUndefined();
        expect(r.structuredContent.lines[0].unit_price).not.toBe(1);
        created++;
        continue;
      }
      expect(r.isError, JSON.stringify(args)).toBe(true);
      expect(r.content![0]!.text, JSON.stringify(args)).toMatch(message);
    }
    expect(await countOrders(u.orgId)).toBe(before + created);
  });

  it("is all or nothing: if a line fails after the header was written, the header is rolled back too", async () => {
    const u = await newUserWithSales("atomic");
    const before = await countOrders(u.orgId);
    // Wrap the real connection so the order_items INSERT fails, AFTER the orders INSERT ran.
    const failing = await forTenant({ orgId: u.orgId, tier: "shared", databaseBinding: null }, async (db) => {
      const broken: Queryable = {
        query: ((sql: string, params?: unknown[]) => {
          if (String(sql).includes("INSERT INTO order_items")) throw new Error("simulated failure while writing lines");
          return db.query(sql, params);
        }) as Queryable["query"],
      };
      return createOrder(broken, u.orgId, { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    }).then(
      () => "no error",
      (e: Error) => e.message,
    );
    expect(failing).toContain("simulated failure");
    expect(await countOrders(u.orgId)).toBe(before);
  });

  it("writes only into the caller's company", async () => {
    const a = await newUserWithSales("a");
    const b = await newUserWithSales("b");
    const beforeB = await countOrders(b.orgId);
    // Step 16: a company in the input is refused outright, and nothing is written anywhere.
    const forged = await tool(a, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }], org_id: b.orgId });
    expect(forged.isError).toBe(true);
    expect(forged.content![0]!.text).toMatch(/no tool accepts a company or user/);
    expect(await countOrders(b.orgId)).toBe(beforeB);
    const r = await tool(a, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] });
    expect(r.isError).toBeUndefined();
    expect(await countOrders(b.orgId)).toBe(beforeB);
    const owner = await withDb(async (db) => (await db.query("SELECT org_id FROM orders WHERE order_id = $1", [r.structuredContent.order_id])).rows);
    expect(owner).toEqual([{ org_id: a.orgId }]);
  });
});
