import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { callTool, newUser, newUserWithSales, rpcRaw, tokenFor, withDb, type TestUser } from "./helpers";

/** Puts `user` into `orgId` as a member (what an invitation would do). */
async function addMember(user: TestUser, orgId: string, role = "member") {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), orgId, user.id, role, new Date().toISOString())
    .run();
}

const ask = async (u: TestUser, args: Record<string, unknown>) => (await callTool(u, "answer_business_question", args)).result!;

describe("tenant isolation", () => {
  it("company B never sees company A's sales, customers or anomalies", async () => {
    const alice = await newUserWithSales("alice"); // company A has the sample sales
    const bob = await newUser("bob"); // company B has none
    for (const question of ["best_customers", "monthly_revenue", "top_products", "quiet_customers", "price_history"]) {
      const r = await ask(bob, { question, limit: 20 });
      expect(r.structuredContent.rows, question).toEqual([]);
    }
    const cmp = (await callTool(bob, "compare_designs", { question: "customer_cities" })).result!;
    expect(cmp.structuredContent.flat.rows).toEqual([]);
    expect(JSON.stringify(cmp)).not.toContain("ayesha");
    // Alice still sees her own data.
    expect((await ask(alice, { question: "best_customers" })).structuredContent.rows.length).toBeGreaterThan(0);
  });

  it("two companies with data each see only their own numbers", async () => {
    const alice = await newUserWithSales("alice");
    const bob = await newUserWithSales("bob");
    // Make company B different: delete one of its orders (directly in the database).
    await withDb((db) => db.query("DELETE FROM orders WHERE org_id = $1 AND order_id = 'SO-1001'", [bob.orgId]));
    const a = (await ask(alice, { question: "average_order_value" })).structuredContent.rows[0];
    const b = (await ask(bob, { question: "average_order_value" })).structuredContent.rows[0];
    expect(b.orders).toBe(a.orders - 1);
  });

  it("the same person in two companies sees each company's data separately", async () => {
    const alice = await newUserWithSales("alice");
    const bob = await newUser("bob"); // empty company
    await addMember(alice, bob.orgId);
    const aliceInB: TestUser = { ...alice, orgId: bob.orgId, token: await tokenFor(alice.id, bob.orgId) };
    expect((await ask(alice, { question: "best_customers" })).structuredContent.rows.length).toBeGreaterThan(0);
    expect((await ask(aliceInB, { question: "best_customers" })).structuredContent.rows).toEqual([]);
  });

  it("a signed token that names a company the user is NOT in is refused", async () => {
    const alice = await newUserWithSales("alice");
    const bob = await newUser("bob");
    const forged = await tokenFor(bob.id, alice.orgId); // valid signature, wrong company
    const r = await rpcRaw("tools/call", { name: "answer_business_question", arguments: { question: "best_customers" } }, forged, "answer_business_question");
    expect(r.status).toBe(403);
    expect(JSON.stringify(r.body)).not.toContain("Traders");
  });

  it("tool inputs cannot carry a company: orgId/org_id/userId are refused (step 16), other extras change nothing", async () => {
    const alice = await newUserWithSales("alice");
    const bob = await newUser("bob");
    for (const extra of [{ orgId: alice.orgId }, { org_id: alice.orgId }, { userId: alice.id }]) {
      const r = await ask(bob, { question: "best_customers", ...extra });
      expect(r.isError).toBe(true);
      expect(r.content![0]!.text).toMatch(/no tool accepts a company or user/);
      expect(JSON.stringify(r)).not.toContain(alice.orgId);
    }
    // A name the guard does not know is dropped by the schema: still bob's own (empty) data.
    expect((await ask(bob, { question: "best_customers", company: alice.orgId })).structuredContent.rows).toEqual([]);
    const cmp = (await callTool(bob, "compare_designs", { question: "total_revenue", orgId: alice.orgId })).result!;
    expect(cmp.isError).toBe(true);
    expect(cmp.structuredContent).toBeUndefined();
  });

  it("no tool declares a company or user input", async () => {
    const u = await newUser("alice");
    const tools = (await rpcRaw("tools/list", {}, u.token)).body.result!.tools as { inputSchema: { properties?: Record<string, unknown> } }[];
    for (const t of tools) {
      const keys = Object.keys(t.inputSchema.properties ?? {}).map((k) => k.toLowerCase());
      expect(keys.some((k) => k.includes("org") || k.includes("user") || k.includes("tenant") || k.includes("company") || k.includes("sql"))).toBe(false);
    }
  });

  it("every sales query in the code filters by org_id = $1 (the verified company)", async () => {
    const files = await Promise.all(["sales", "designs"].map((f) => import(`../src/${f}.ts?raw`).then((m) => m.default as string)));
    for (const source of files) {
      const queries = source.match(/`[^`]*FROM\s+(orders|order_items|customers|products|categories|staging\.flat_sales)[^`]*`/g) ?? [];
      expect(queries.length).toBeGreaterThan(0);
      for (const q of queries) expect(q, q).toMatch(/org_id = \$1/);
    }
  });
});

describe("memberships", () => {
  it("the database refuses a second membership for the same person in the same company", async () => {
    const u = await newUser("alice");
    await expect(addMember(u, u.orgId, "member")).rejects.toThrow(/UNIQUE/i);
  });
});

describe("roles", () => {
  it("an admin can list company members; a member gets a clear 403-style error", async () => {
    const admin = await newUser("admin");
    const dana = await newUser("dana");
    await addMember(dana, admin.orgId, "member");
    const danaInA: TestUser = { ...dana, orgId: admin.orgId, token: await tokenFor(dana.id, admin.orgId) };

    const ok = await callTool(admin, "list_company_members", {});
    const members = ok.result!.structuredContent.members as { userId: string; role: string }[];
    expect(members.map((m) => m.userId).sort()).toEqual([admin.id, dana.id].sort());

    const no = await callTool(danaInA, "list_company_members", {});
    expect(no.result!.isError).toBe(true);
    expect(no.result!.content![0]!.text).toContain("403");
  });

  it("list_company_members only ever shows the caller's own company", async () => {
    const a = await newUser("a");
    const b = await newUser("b");
    const members = (await callTool(a, "list_company_members", {})).result!.structuredContent.members as { userId: string }[];
    expect(members.map((m) => m.userId)).toEqual([a.id]);
    expect(JSON.stringify(members)).not.toContain(b.id);
  });

  it("a demotion takes effect on the very next call, with the same token", async () => {
    const admin = await newUser("admin");
    expect((await callTool(admin, "list_company_members", {})).result!.isError).toBeUndefined();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(admin.id, admin.orgId).run();
    expect((await callTool(admin, "list_company_members", {})).result!.isError).toBe(true);
  });

  it("removing a member locks them out on the very next call, with the same token", async () => {
    const admin = await newUser("admin");
    const erin = await newUser("erin");
    await addMember(erin, admin.orgId);
    const erinInA: TestUser = { ...erin, orgId: admin.orgId, token: await tokenFor(erin.id, admin.orgId) };
    expect((await rpcRaw("tools/list", {}, erinInA.token)).status).toBe(200);
    await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1 AND organizationId = ?2").bind(erin.id, admin.orgId).run();
    expect((await rpcRaw("tools/list", {}, erinInA.token)).status).toBe(403);
  });
});
