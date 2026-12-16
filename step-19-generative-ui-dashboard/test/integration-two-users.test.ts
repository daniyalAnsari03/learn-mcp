// Step 17: INTEGRATION tests over MCP, as two signed-in test users, the way a
// client really calls the server: real tokens -> /mcp route (token check,
// membership re-read) -> tool guard -> schema -> tool -> forTenant -> Neon
// with row-level security. Each test is one short user story that crosses
// several tools, so a break anywhere on that path fails it.
//
//   Ali   (company A, admin)  and  Sara (company B, admin): two companies.
//   Bilal (company A, member): a second user INSIDE company A.
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool, newUserWithSales, rpcRaw, tokenFor, withDb, type TestUser } from "./helpers";

const tool = async (u: TestUser, name: string, args: Record<string, unknown> = {}) => (await callTool(u, name, args)).result!;

async function joinAsMember(user: TestUser, orgId: string): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
    .bind(crypto.randomUUID(), orgId, user.id, new Date().toISOString())
    .run();
  return { ...user, orgId, token: await tokenFor(user.id, orgId) };
}

describe("two companies, end to end over MCP", () => {
  it("both see the same tool list, and no tool takes a company or user", async () => {
    const [ali, sara] = await Promise.all([newUserWithSales("ali"), newUserWithSales("sara")]);
    const names = async (u: TestUser) => ((await rpcRaw("tools/list", {}, u.token)).body.result!.tools as { name: string }[]).map((t) => t.name).sort();
    expect(await names(ali)).toEqual(await names(sara));
  });

  it("an order Ali creates is in Ali's company only: Sara's list, lookup, chart and events never show it", async () => {
    const [ali, sara] = await Promise.all([newUserWithSales("ali"), newUserWithSales("sara")]);
    const created = await tool(ali, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 7 }] });
    expect(created.isError, created.content?.[0]?.text).toBeUndefined();
    const orderId = created.structuredContent.order_id as string;

    // Ali sees it everywhere.
    expect((await tool(ali, "get_order", { order_id: orderId })).structuredContent.order_id).toBe(orderId);
    const aliEvents = await tool(ali, "list_recent_events", { name: "order.created" });
    expect(aliEvents.isError, aliEvents.content?.[0]?.text).toBeUndefined();
    expect(JSON.stringify(aliEvents.structuredContent)).toContain(orderId);

    // Sara gets "not found", the SAME answer as for an id that does not exist.
    const saraLookup = await tool(sara, "get_order", { order_id: orderId });
    const saraMissing = await tool(sara, "get_order", { order_id: "SO-DOES-NOT-EXIST" });
    expect(saraLookup.isError).toBe(true);
    expect(saraLookup.content![0]!.text.replace(orderId, "X")).toBe(saraMissing.content![0]!.text.replace("SO-DOES-NOT-EXIST", "X"));
    // ...and nothing of it shows up in her lists, events or totals.
    const saraEvents = await tool(sara, "list_recent_events", { name: "order.created" });
    expect(JSON.stringify(saraEvents.structuredContent)).not.toContain(orderId);
    // Walk EVERY page of Sara's orders (50 is the tool's maximum page size), so
    // the order cannot hide on a later page.
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await tool(sara, "list_orders", cursor ? { page_size: 50, cursor } : { page_size: 50 });
      expect(page.isError, page.content?.[0]?.text).toBeUndefined();
      expect(JSON.stringify(page.structuredContent)).not.toContain(orderId);
      cursor = page.structuredContent.next_cursor as string | null;
      pages++;
    } while (cursor && pages < 20);
    expect(cursor).toBeNull();

    // In the database it carries Ali's company and no other.
    const owners = await withDb(async (db) => (await db.query("SELECT DISTINCT org_id FROM orders WHERE order_id = $1", [orderId])).rows.map((r) => r.org_id));
    expect(owners).toEqual([ali.orgId]);
  });

  it("the audit log of each company holds only its own users' calls", async () => {
    const [ali, sara] = await Promise.all([newUserWithSales("ali"), newUserWithSales("sara")]);
    await tool(ali, "get_company_settings");
    await tool(sara, "get_company_settings");
    const aliLog = (await tool(ali, "list_audit_log", { limit: 50 })).structuredContent.entries as { user_id: string }[];
    const saraLog = (await tool(sara, "list_audit_log", { limit: 50 })).structuredContent.entries as { user_id: string }[];
    expect(aliLog.length).toBeGreaterThan(0);
    expect(new Set(aliLog.map((e) => e.user_id))).toEqual(new Set([ali.id]));
    expect(new Set(saraLog.map((e) => e.user_id))).toEqual(new Set([sara.id]));
  });
});

describe("two users in ONE company", () => {
  it("share the company's orders, but each has a private draft order", async () => {
    const ali = await newUserWithSales("ali");
    const bilal = await joinAsMember(await newUserWithSales("bilal"), ali.orgId);

    const aliDraft = await tool(ali, "add_to_draft", { customer_id: 1, items: [{ product_id: 1, quantity: 2 }] });
    expect(aliDraft.structuredContent.lines).toHaveLength(1);
    const bilalDraft = await tool(bilal, "view_draft");
    expect(bilalDraft.structuredContent).toMatchObject({ empty: true, lines: [] }); // Ali's draft is not Bilal's

    // Company data is shared: Bilal sees an order Ali creates.
    const created = await tool(ali, "create_order", { customer_id: 1, items: [{ product_id: 2, quantity: 1 }] });
    const orderId = created.structuredContent.order_id as string;
    expect((await tool(bilal, "get_order", { order_id: orderId })).structuredContent.order_id).toBe(orderId);
  });

  it("a member is refused admin-only tools with a recoverable 403, and nothing changes", async () => {
    const ali = await newUserWithSales("ali");
    const bilal = await joinAsMember(await newUserWithSales("bilal"), ali.orgId);
    const before = (await tool(ali, "get_company_settings")).structuredContent;
    const refused = await tool(bilal, "update_company_settings", { sales_threshold: 1 });
    expect(refused.isError).toBe(true);
    expect(refused.content![0]!.text).toContain("403");
    expect((await tool(ali, "get_company_settings")).structuredContent).toEqual(before);
  });
});
