// Step 9: MCP Apps widgets. Checks the wiring the host relies on (tool ->
// ui:// resource -> self-contained HTML page), that every widget tool still
// answers in text for hosts without widgets, and that the data a widget gets,
// and the tool a widget calls back, stay inside the caller's company.
import { describe, expect, it } from "vitest";
import { RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import { WIDGETS } from "../src/widgets";
import { callTool, newUserWithSales, ownerWriteAs, rpcRaw } from "./helpers";

const LINKS: Record<string, string> = {
  show_sales_dashboard: WIDGETS.dashboard,
  list_orders: WIDGETS.ordersTable,
  get_sales_summary: WIDGETS.salesChart,
  show_order_form: WIDGETS.orderForm,
  // Step 14: the report's progress and result.
  generate_sales_report: WIDGETS.taskStatus,
  get_report_status: WIDGETS.taskStatus,
  // Step 20: plan and usage (no checkout inside).
  get_my_plan: WIDGETS.myPlan,
};

describe("tool to widget links", () => {
  it("each widget tool names its ui:// resource in _meta.ui.resourceUri; other tools name none", async () => {
    const u = await newUserWithSales("links");
    const r = await rpcRaw("tools/list", {}, u.token);
    expect(r.status).toBe(200);
    const tools = r.body.result!.tools as { name: string; _meta?: { ui?: { resourceUri?: string } } }[];
    for (const t of tools) {
      expect(t._meta?.ui?.resourceUri, t.name).toBe(LINKS[t.name]);
    }
    // create_order has no screen of its own, but stays visible to the model
    // AND callable from the order form (default visibility).
    const create = tools.find((t) => t.name === "create_order")!;
    expect(create).toBeDefined();
  });

  it("lists the widget pages as resources with the MCP Apps mime type", async () => {
    const u = await newUserWithSales("res-list");
    const r = await rpcRaw("resources/list", {}, u.token);
    expect(r.status).toBe(200);
    const resources = r.body.result!.resources as { uri: string; mimeType: string }[];
    for (const uri of Object.values(WIDGETS)) {
      expect(resources.find((x) => x.uri === uri)?.mimeType, uri).toBe(RESOURCE_MIME_TYPE);
    }
  });

  it("serves each page as one self-contained HTML file that loads nothing from outside", async () => {
    const u = await newUserWithSales("res-read");
    for (const uri of Object.values(WIDGETS)) {
      const r = await rpcRaw("resources/read", { uri }, u.token);
      expect(r.status, uri).toBe(200);
      const [content] = r.body.result!.contents as { uri: string; mimeType: string; text: string; _meta?: { ui?: { csp?: Record<string, string[]> } } }[];
      expect(content!.mimeType).toBe(RESOURCE_MIME_TYPE);
      expect(content!.text.startsWith("<!doctype html>")).toBe(true);
      // No <script src=...>, no stylesheet links: the sandbox would block them.
      expect(content!.text).not.toMatch(/<script[^>]+src=/i);
      expect(content!.text).not.toMatch(/<link[^>]+href=/i);
      // Empty CSP lists = the page may reach no outside origin.
      expect(content!._meta?.ui?.csp).toEqual({ connectDomains: [], resourceDomains: [] });
      // The page holds no business data: data comes only in tool results.
      expect(content!.text).not.toContain("Ayesha Traders");
    }
  });

  it("refuses the widget pages without a valid token", async () => {
    const r = await rpcRaw("resources/read", { uri: WIDGETS.ordersTable }, null);
    expect(r.status).toBe(401);
  });
});

describe("composed dashboards", () => {
  it("returns only requested panels and handles an empty personal workspace", async () => {
    const user = await newUserWithSales("dashboard-empty");
    const reply = await callTool(user, "show_sales_dashboard", { panels: ["draft", "import", "report"] });
    expect(reply.result?.isError).toBeUndefined();
    expect(reply.result!.structuredContent).toMatchObject({
      panels: ["draft", "import", "report"], draft: expect.any(String), import: expect.stringContaining("not started"),
    });
    expect(reply.result!.structuredContent).not.toHaveProperty("form");
    expect(reply.result!.structuredContent).not.toHaveProperty("report");
    expect(reply.result!.content![0]!.text).toContain("not started any report");
  });

  it("rejects unapproved, repeated, cross-company and reversed-date requests", async () => {
    const user = await newUserWithSales("dashboard-input");
    for (const args of [
      { panels: ["html"] }, { panels: ["chart", "chart"] }, { panels: ["form"], orgId: "other" },
      { panels: ["kpi"], from: "2026-11-30", to: "2026-11-01" },
    ]) {
      const reply = await callTool(user, "show_sales_dashboard", args);
      expect(Boolean(reply.error || reply.result?.isError)).toBe(true);
    }
  });
});

describe("text behind every screen", () => {
  it("each widget tool returns a short text answer AND structured data", async () => {
    const u = await newUserWithSales("fallback");
    const calls: [string, Record<string, unknown>][] = [
      ["show_sales_dashboard", { panels: ["kpi", "chart", "table"] }],
      ["list_orders", { page_size: 5 }],
      ["get_sales_summary", { group_by: "month" }],
      ["show_order_form", {}],
    ];
    for (const [name, args] of calls) {
      const r = (await callTool(u, name, args)).result!;
      expect(r.isError, name).toBeUndefined();
      expect(r.content![0]!.text.length, name).toBeGreaterThan(20);
      expect(r.structuredContent, name).toBeDefined();
      // Small enough for any host's tool-result cap.
      expect(JSON.stringify(r).length, name).toBeLessThan(130_000);
    }
  });
});

describe("the order form, end to end", () => {
  it("offers only the caller's own customers and products", async () => {
    const a = await newUserWithSales("form-a");
    const b = await newUserWithSales("form-b");
    await ownerWriteAs(a.orgId, [
      ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 900301, 'Widget Only A Traders', 'wa@example.com', 'Quetta')", [a.orgId]],
      ["INSERT INTO products (org_id, product_id, name, list_price, category_id) VALUES ($1, 900301, 'Widget Only A Saffron', 999, 1)", [a.orgId]],
    ]);
    const formA = JSON.stringify((await callTool(a, "show_order_form")).result!.structuredContent);
    const formB = JSON.stringify((await callTool(b, "show_order_form")).result!.structuredContent);
    expect(formA).toContain("Widget Only A Traders"); // positive control
    expect(formA).toContain("Widget Only A Saffron");
    expect(formB).not.toContain("Widget Only A");
  });

  it("the form's create_order call works for the caller, and refuses another company's ids", async () => {
    const a = await newUserWithSales("form-create-a");
    const b = await newUserWithSales("form-create-b");
    await ownerWriteAs(a.orgId, [
      ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 900302, 'Form A Customer', 'fa@example.com', 'Quetta')", [a.orgId]],
      ["INSERT INTO products (org_id, product_id, name, list_price, category_id) VALUES ($1, 900302, 'Form A Product', 50, 1)", [a.orgId]],
    ]);
    // Exactly what the widget sends: ids picked from the form, no company, no price.
    const args = { customer_id: 900302, items: [{ product_id: 900302, quantity: 3 }] };
    const ok = (await callTool(a, "create_order", args)).result!;
    expect(ok.isError).toBeUndefined();
    expect(ok.structuredContent.total).toBe(150);
    // B replays the same call (for example a tampered widget): A's ids don't exist for B.
    const refused = (await callTool(b, "create_order", args)).result!;
    expect(refused.isError).toBe(true);
    expect(refused.content![0]!.text).toContain("was not found");
    expect(JSON.stringify(refused)).not.toContain("Form A Customer");
  });
});
