import { describe, expect, it } from "vitest";
import { QUESTIONS } from "../src/sales";
import { callTool, flatLinesByHand, newUserWithSales, rpcRaw } from "./helpers";

const ask = async (u: Awaited<ReturnType<typeof newUserWithSales>>, args: Record<string, unknown>) => (await callTool(u, "answer_business_question", args)).result!;
const sum = (xs: number[]) => Math.round(xs.reduce((a, b) => a + b, 0) * 100) / 100;

describe("answer_business_question (fixed SQL on real Postgres)", () => {
  it("answers all ten named questions without error", async () => {
    const u = await newUserWithSales("analyst");
    for (const question of Object.keys(QUESTIONS)) {
      const r = await ask(u, { question });
      expect(r.isError, `${question}: ${r.content?.[0]?.text}`).toBeUndefined();
      expect(r.structuredContent.question).toBe(question);
      expect(r.structuredContent.rows.length, question).toBeGreaterThan(0);
    }
  }, 240_000); // ten tool calls in a row, each several round trips to Neon in Singapore

  it("monthly revenue adds up to the total worked out by hand from the spreadsheet", async () => {
    const u = await newUserWithSales("analyst");
    const byHand = await flatLinesByHand(u.orgId);
    const r = await ask(u, { question: "monthly_revenue" });
    const rows = r.structuredContent.rows as { month: string; revenue: number }[];
    expect(sum(rows.map((x) => x.revenue))).toBe(sum(byHand.map((l) => l.amount)));
    // One month checked on its own: November 2026.
    const nov = rows.find((x) => x.month === "2026-11")!;
    expect(nov.revenue).toBe(sum(byHand.filter((l) => l.date.startsWith("2026-11")).map((l) => l.amount)));
  });

  it("year and month filters narrow the answer ('who bought the most last month?')", async () => {
    const u = await newUserWithSales("analyst");
    const byHand = (await flatLinesByHand(u.orgId)).filter((l) => l.date.startsWith("2026-11"));
    const r = await ask(u, { question: "best_customers", year: 2026, month: 11, limit: 20 });
    const rows = r.structuredContent.rows as { customer: string; revenue: number }[];
    expect(sum(rows.map((x) => x.revenue))).toBe(sum(byHand.map((l) => l.amount)));
    expect(rows[0]!.revenue).toBeGreaterThanOrEqual(rows.at(-1)!.revenue); // ranked, biggest first
  });

  it("top products respects the limit and ranks by revenue", async () => {
    const u = await newUserWithSales("analyst");
    const rows = (await ask(u, { question: "top_products", limit: 3 })).structuredContent.rows as { revenue: number }[];
    expect(rows).toHaveLength(3);
    expect(rows[0]!.revenue).toBeGreaterThanOrEqual(rows[1]!.revenue);
  });

  it("price_history shows the copy on purpose: rice sold at 1450 and 1590, catalog price 1590", async () => {
    const u = await newUserWithSales("analyst");
    const rows = (await ask(u, { question: "price_history", limit: 20 })).structuredContent.rows as Record<string, unknown>[];
    expect(rows).toContainEqual(
      expect.objectContaining({ product: "Basmati Rice 5kg", catalog_price: 1590, lowest_price_charged: 1450, highest_price_charged: 1590 }),
    );
  });

  it("refuses bad input with a clear, recoverable error", async () => {
    const u = await newUserWithSales("analyst");
    const unknown = await ask(u, { question: "drop_all_tables" });
    expect(unknown.isError).toBe(true);
    const monthOnly = await ask(u, { question: "monthly_revenue", month: 11 });
    expect(monthOnly.isError).toBe(true);
    expect(monthOnly.content![0]!.text).toContain("year");
    const tooMany = await ask(u, { question: "top_products", limit: 500 });
    expect(tooMany.isError).toBe(true);
  });

  it("never accepts SQL: an extra 'sql' field is ignored and the answer is the normal one", async () => {
    const u = await newUserWithSales("analyst");
    const normal = await ask(u, { question: "average_order_value" });
    const sneaky = await ask(u, { question: "average_order_value", sql: "SELECT * FROM customers" });
    expect(sneaky.structuredContent).toEqual(normal.structuredContent);
  });

  it("an empty company gets an empty answer with a hint, not an error", async () => {
    const { newUser } = await import("./helpers");
    const u = await newUser("newcomer");
    const r = await ask(u, { question: "best_customers" });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent.rows).toEqual([]);
    expect(r.content![0]!.text).toContain("No sales");
  });
});

describe("compare_designs", () => {
  it("finds the customer with two cities in the flat table, and one city in customers", async () => {
    const u = await newUserWithSales("analyst");
    const r = (await callTool(u, "compare_designs", { question: "customer_cities" })).result!;
    const flat = r.structuredContent.flat.rows as { email: string; cities: string }[];
    const ayesha = flat.find((x) => x.email === "ayesha.traders@example.com")!;
    expect(ayesha.cities.split(" / ").sort()).toEqual(["Hyderabad", "Karachi"]);
    expect(r.structuredContent.normalized.rows).toContainEqual({ email: "ayesha.traders@example.com", name: "Ayesha Traders", city: "Hyderabad" });
    expect(r.structuredContent.anomalies.join(" ")).toContain("Update anomaly");
  });

  it("shows the flat total leaving out the multi-product rows", async () => {
    const u = await newUserWithSales("analyst");
    const byHand = sum((await flatLinesByHand(u.orgId)).map((l) => l.amount));
    const r = (await callTool(u, "compare_designs", { question: "total_revenue" })).result!;
    expect(r.structuredContent.normalized.rows[0].revenue).toBe(byHand);
    expect(r.structuredContent.flat.rows[0].revenue_from_summable_rows).toBeLessThan(byHand);
    expect(r.structuredContent.anomalies[0]).toContain("1NF");
  });

  it("product_prices and category_names report their anomalies", async () => {
    const u = await newUserWithSales("analyst");
    const prices = (await callTool(u, "compare_designs", { question: "product_prices" })).result!;
    expect(JSON.stringify(prices.structuredContent.flat.rows)).toContain("Basmati Rice 5kg");
    const cats = (await callTool(u, "compare_designs", { question: "category_names" })).result!;
    expect(cats.structuredContent.anomalies.join(" ")).toContain("Groceries");
    expect((cats.structuredContent.normalized.rows as { category: string }[]).map((c) => c.category)).toEqual([
      "Beverages",
      "Grocery",
      "Household",
      "Personal Care",
    ]);
  });
});

describe("describe_schema", () => {
  it("lists the 3NF tables with keys that include org_id, and no data rows", async () => {
    const u = await newUserWithSales("analyst");
    const r = (await callTool(u, "describe_schema", {})).result!;
    const tables = r.structuredContent.tables as { table: string; primaryKey: string; foreignKeys: string[] }[];
    expect(tables.map((t) => t.table)).toEqual(["customers", "categories", "products", "orders", "order_items", "policy_documents", "policy_passages", "staging.flat_sales"]);
    const items = tables.find((t) => t.table === "order_items")!;
    expect(items.primaryKey).toBe("PRIMARY KEY (org_id, order_id, product_id)");
    expect(items.foreignKeys).toContain("FOREIGN KEY (org_id, order_id) REFERENCES orders(org_id, order_id) ON DELETE CASCADE");
    expect(JSON.stringify(r)).not.toContain("ayesha"); // the design only, no customer data
  });

  it("read tools are read-only; write tools say whether they overwrite or delete; all have output schemas", async () => {
    const u = await newUserWithSales("analyst");
    const tools = (await rpcRaw("tools/list", {}, u.token)).body.result!.tools as { name: string; annotations: Record<string, boolean>; outputSchema?: unknown }[];
    expect(tools.map((t) => t.name).sort()).toEqual(["add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders", "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products", "generate_sales_report", "get_company_playbook", "get_company_settings", "get_import_status", "get_my_plan", "get_order", "get_report_status", "get_sales_summary", "invite_member", "list_audit_log", "list_company_members", "list_my_companies", "list_orders", "list_recent_events", "remove_member", "search_sales_policy", "show_order_form", "show_sales_dashboard", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan", "view_draft"]);
    const writes: Record<string, Record<string, boolean>> = {
      add_policy_document: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      create_order: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      invite_member: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      update_company_settings: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      update_company_playbook: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      remove_member: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      // Step 11: the draft order tools.
      add_to_draft: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      clear_draft: { readOnlyHint: false, destructiveHint: true, idempotentHint: true },
      submit_draft: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      // Step 12: the bulk import (adds orders; the same file twice imports twice).
      bulk_import_orders: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      // Step 13: a report run records a report; approving twice is the same as once.
      start_sales_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      // Step 14: the same report as a task.
      generate_sales_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: false },
      approve_report: { readOnlyHint: false, destructiveHint: false, idempotentHint: true },
      // Step 20: starts a Stripe Checkout page (outside this server); the plan changes only by Stripe's webhook.
      upgrade_plan: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    };
    for (const t of tools) {
      if (writes[t.name]) {
        expect(t.annotations, t.name).toMatchObject(writes[t.name]!);
      } else {
        expect(t.annotations, t.name).toMatchObject({ readOnlyHint: true, destructiveHint: false });
      }
      expect(t.outputSchema, t.name).toBeDefined();
    }
  });
});
