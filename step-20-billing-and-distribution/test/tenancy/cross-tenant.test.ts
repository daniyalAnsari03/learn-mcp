// THE CROSS-TENANT SUITE (step 7). Company A is on the SHARED tier, company
// C is on the DEDICATED tier (its own database), company B is shared too.
// Every test acts as one company and tries to reach another's data through
// every way in: tools, guessed ids, resources and prompts, KV keys, a query
// with its WHERE clause removed, a company the user is not in, and access
// after removal or demotion. Every attempt must fail.
import { env, exports } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { connectionFor, forTenant } from "../../src/db";
import { tenantKey } from "../../src/tenant";
import { WIDGETS } from "../../src/widgets";
import {
  BASE,
  callTool,
  newDedicatedUserWithSales,
  newUser,
  newUserWithSales,
  ownerWriteAs,
  rpcRaw,
  tokenFor,
  withDb,
  type TestUser,
} from "../helpers";

const C_MARKER = "Cobalt Private";
const A_MARKER = "Amber Shared";
const MARKER_ID = 900050;

let a: TestUser; // shared tier
let c: TestUser; // dedicated tier

async function plant(orgId: string, marker: string, which: "shared" | "dedicated") {
  await ownerWriteAs(
    orgId,
    [
      ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, 'p@example.com', 'Gwadar')", [orgId, MARKER_ID, `${marker} Traders`]],
      ["INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, '2026-11-29', $3)", [orgId, `PV-${MARKER_ID}`, MARKER_ID]],
      ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, 1, 7, 77)", [orgId, `PV-${MARKER_ID}`]],
    ],
    which,
  );
}

const text = (reply: unknown) => JSON.stringify(reply);
const ordersIn = (which: "shared" | "dedicated", orgId: string) =>
  withDb(async (db) => Number((await db.query("SELECT count(*) AS n FROM orders WHERE org_id = $1", [orgId])).rows[0].n), which);

/** Puts `user` into `orgId` with a role (what an accepted invitation does). */
async function addMember(user: TestUser, orgId: string, role = "member"): Promise<TestUser> {
  await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, ?4, ?5)")
    .bind(crypto.randomUUID(), orgId, user.id, role, new Date().toISOString())
    .run();
  return { ...user, orgId, token: await tokenFor(user.id, orgId) };
}

beforeAll(async () => {
  a = await newUserWithSales("shared-a");
  c = await newDedicatedUserWithSales("dedicated-c");
  await plant(a.orgId, A_MARKER, "shared");
  await plant(c.orgId, C_MARKER, "dedicated");
});

describe("dashboard isolation", () => {
  it("routes the same composed view to each caller's own data", async () => {
    for (const [caller, own, other] of [[a, A_MARKER, C_MARKER], [c, C_MARKER, A_MARKER]] as const) {
      const reply = await callTool(caller, "show_sales_dashboard", {
        panels: ["kpi", "chart", "table", "form"], group_by: "customer",
        from: "2026-11-29", to: "2026-11-29",
      });
      expect(reply.result?.isError).toBeUndefined();
      const data = reply.result!.structuredContent;
      expect(text(data.form)).toContain(own);
      expect(text(data.table)).toContain(own);
      expect(data.totals).toEqual(data.chart.totals);
      expect(data.table.matching.revenue).toBe(data.totals.revenue);
      expect(text(reply)).not.toContain(other);
    }
  });
});

describe("the tenant router", () => {
  it("sends the dedicated company's queries to ITS database and the shared company's to the shared one", async () => {
    const before = { aShared: await ordersIn("shared", a.orgId), cDedicated: await ordersIn("dedicated", c.orgId) };
    const ra = (await callTool(a, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] })).result!;
    const rc = (await callTool(c, "create_order", { customer_id: 1, items: [{ product_id: 1, quantity: 1 }] })).result!;
    expect(ra.isError).toBeUndefined();
    expect(rc.isError).toBeUndefined();
    expect(await ordersIn("shared", a.orgId)).toBe(before.aShared + 1);
    expect(await ordersIn("dedicated", c.orgId)).toBe(before.cDedicated + 1);
    // C's data is not in the shared database at all, and A's is not in C's.
    expect(await ordersIn("shared", c.orgId)).toBe(0);
    expect(await ordersIn("dedicated", a.orgId)).toBe(0);
  });

  it("each company sees its own marker and never the other's", async () => {
    const seenByA = text(await callTool(a, "list_orders", { page_size: 50, from: "2026-11-01" }));
    const seenByC = text(await callTool(c, "list_orders", { page_size: 50, from: "2026-11-01" }));
    expect(seenByA).toContain(A_MARKER);
    expect(seenByA).not.toContain(C_MARKER);
    expect(seenByC).toContain(C_MARKER);
    expect(seenByC).not.toContain(A_MARKER);
  });

  it("fails closed: a dedicated company whose binding is missing gets an error, never the shared database", () => {
    expect(() => connectionFor({ orgId: c.orgId, tier: "dedicated", databaseBinding: "HYPERDRIVE_TENANT_MISSING" })).toThrow(/No Hyperdrive binding/);
    expect(() => connectionFor({ orgId: c.orgId, tier: "dedicated", databaseBinding: "HYPERDRIVE" })).toThrow(/valid database binding/);
    expect(() => connectionFor({ orgId: c.orgId, tier: "dedicated", databaseBinding: null })).toThrow();
    expect(() => connectionFor({ orgId: a.orgId, tier: "shared", databaseBinding: "HYPERDRIVE_TENANT_ENTERPRISE" })).toThrow();
  });

  it("the tier comes from the shared tenants table, and the server cannot change it", async () => {
    const code = await withDb(async () => null).then(() =>
      forTenant({ orgId: a.orgId, tier: "shared", databaseBinding: null }, (db) =>
        db.query("UPDATE tenants SET tier = 'dedicated', database_binding = 'HYPERDRIVE_TENANT_ENTERPRISE' WHERE org_id = $1", [a.orgId]),
      ).then(
        () => "ran",
        (e: { code?: string }) => e.code,
      ),
    );
    expect(code).toBe("42501"); // the connector role has SELECT only on tenants
  });
});

describe("guessed order ids", () => {
  it("A asking for C's order id gets the same 'not found' as for an id that does not exist", async () => {
    const guessed = (await callTool(a, "get_order", { order_id: `PV-${MARKER_ID}` })).result!;
    // A has its own PV-900050 too, so use an id only C has: C's server-made order ids are random.
    const cOrders = (await callTool(c, "list_orders", { page_size: 50, customer: "Cobalt" })).result!.structuredContent.orders as { order_id: string }[];
    expect(cOrders.length).toBeGreaterThan(0);
    expect(guessed.structuredContent.customer.name).toBe(`${A_MARKER} Traders`); // A's own order of that id, not C's
    const cOnly = (await callTool(c, "create_order", { customer_id: MARKER_ID, items: [{ product_id: 2, quantity: 1 }] })).result!.structuredContent.order_id as string;
    const fromA = (await callTool(a, "get_order", { order_id: cOnly })).result!;
    const missing = (await callTool(a, "get_order", { order_id: "SO-W000000000" })).result!;
    expect(fromA.isError).toBe(true);
    expect(fromA.content![0]!.text.replace(cOnly, "ID")).toBe(missing.content![0]!.text.replace("SO-W000000000", "ID"));
    expect(text(fromA)).not.toContain(C_MARKER);
  });
});

describe("resources, prompts and KV keys", () => {
  it("the only resources are the data-free widget pages and the skill template; no prompts; no other company's data", async () => {
    // Step 9 adds the ui:// widget pages. They are the same static HTML for
    // every company and hold no data (data reaches them only in tool results).
    const widgetUris = Object.values(WIDGETS).sort();
    for (const [method, params] of [
      ["resources/list", {}],
      ["prompts/list", {}],
      ["resources/read", { uri: `note://${c.orgId}/1` }],
      ["resources/templates/list", {}],
    ] as const) {
      const r = await rpcRaw(method, params, a.token);
      const listed = (r.body.result?.resources ?? r.body.result?.prompts ?? r.body.result?.resourceTemplates ?? []) as { uri?: string }[];
      if (method === "resources/list") expect(listed.map((x) => x.uri).sort(), method).toEqual(widgetUris);
      // Step 10: the ONE template is the skills extension's skill://stockroom/{+path}.
      // It has no company in it; what it serves is checked in test/skills.test.ts.
      else if (method === "resources/templates/list") expect(listed.map((x) => (x as { uriTemplate?: string }).uriTemplate), method).toEqual(["skill://stockroom/{+path}"]);
      else expect(listed, method).toEqual([]);
      expect(text(r.body)).not.toContain(C_MARKER);
    }
    // Reading a widget page as A shows nothing of C's (or A's) data.
    for (const uri of widgetUris) {
      const page = text((await rpcRaw("resources/read", { uri }, a.token)).body);
      expect(page).not.toContain(C_MARKER);
      expect(page).not.toContain(A_MARKER);
    }
  });

  it("settings live under org:<orgId>:settings; A's change never touches C's key or C's database", async () => {
    const r = (await callTool(a, "update_company_settings", { currency: "usd", sales_threshold: 5000 })).result!;
    expect(r.isError, r.content?.[0]?.text).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ currency: "USD", sales_threshold: 5000 });
    // A reads its new values (cache was cleared), C still has its defaults.
    expect((await callTool(a, "get_company_settings", {})).result!.structuredContent.currency).toBe("USD");
    const cs = (await callTool(c, "get_company_settings", {})).result!.structuredContent;
    expect(cs).toMatchObject({ currency: "PKR", is_default: true });
    // The cache keys are company-scoped and hold only their own company's values.
    const kv = (env as unknown as { TENANT_CACHE: KVNamespace }).TENANT_CACHE;
    expect(await kv.get(tenantKey({ orgId: a.orgId }, "settings"), "json")).toMatchObject({ currency: "USD" });
    expect(await kv.get(tenantKey({ orgId: c.orgId }, "settings"), "json")).toMatchObject({ currency: "PKR" });
    // C's settings row would be in C's own database; A's only in the shared one.
    const rows = await withDb(async (db) => (await db.query("SELECT org_id FROM company_settings")).rows.map((x) => x.org_id), "dedicated");
    expect(rows).not.toContain(a.orgId);
  });

  it("a key part can never smuggle in another company", () => {
    expect(() => tenantKey({ orgId: a.orgId }, `x:org:${c.orgId}`)).toThrow();
    expect(() => tenantKey({ orgId: `${a.orgId}:org:${c.orgId}` }, "settings")).toThrow();
  });
});

describe("a query with its WHERE clause removed", () => {
  it("row-level security still returns only the caller's company, on the shared AND the dedicated database", async () => {
    const tables = ["customers", "categories", "products", "orders", "order_items", "staging.flat_sales", "staging.sales_1nf", "tenants", "company_settings", "policy_documents", "policy_passages", "company_playbook"];
    for (const ctx of [
      { orgId: a.orgId, tier: "shared" as const, databaseBinding: null },
      { orgId: c.orgId, tier: "dedicated" as const, databaseBinding: "HYPERDRIVE_TENANT_ENTERPRISE" },
    ]) {
      for (const t of tables) {
        const orgs = await forTenant(ctx, async (db) => (await db.query(`SELECT DISTINCT org_id FROM ${t}`)).rows.map((r) => r.org_id as string), { readOnly: true });
        for (const o of orgs) expect(o, `${ctx.tier} ${t}`).toBe(ctx.orgId);
      }
    }
  });
});

describe("switching companies, roles and removal", () => {
  it("a token for a company the user is not in is refused, and no tool can switch company", async () => {
    const forged = await tokenFor(a.id, c.orgId);
    expect((await rpcRaw("tools/call", { name: "list_orders", arguments: {} }, forged, "list_orders")).status).toBe(403);
    const mine = (await callTool(a, "list_my_companies", {})).result!.structuredContent;
    expect(mine.companies.map((x: { id: string }) => x.id)).toEqual([a.orgId]);
    expect(mine.how_to_switch).toMatch(/connect again/);
  });

  it("a user in two companies sees each one's data only through that company's token", async () => {
    const both = await newUser("both");
    const inC = await addMember(both, c.orgId);
    const own = (await callTool(both, "list_my_companies", {})).result!.structuredContent;
    expect(own.companies).toHaveLength(2);
    expect(text(await callTool(inC, "list_orders", { customer: "Cobalt" }))).toContain(C_MARKER);
    expect(text(await callTool(both, "list_orders", { customer: "Cobalt" }))).not.toContain(C_MARKER);
  });

  it("members cannot change settings, invite or remove; admins can", async () => {
    const m = await addMember(await newUser("plain-member"), a.orgId, "member");
    for (const [tool, args] of [
      ["update_company_settings", { currency: "EUR" }],
      ["invite_member", { email: "x@example.com" }],
      ["remove_member", { email: "y@example.com" }],
      ["list_company_members", {}],
    ] as const) {
      const r = (await callTool(m, tool, args)).result!;
      expect(r.isError, tool).toBe(true);
      expect(r.content![0]!.text, tool).toContain("403");
    }
  });

  it("remove_member locks the person out on their very next call, same token", async () => {
    const erin = await newUser("erin");
    const erinInA = await addMember(erin, a.orgId);
    expect((await rpcRaw("tools/list", {}, erinInA.token)).status).toBe(200);
    const email = (await env.AUTH_DB.prepare("SELECT email FROM user WHERE id = ?1").bind(erin.id).first<{ email: string }>())!.email;
    const r = (await callTool(a, "remove_member", { email })).result!;
    expect(r.isError, r.content?.[0]?.text).toBeUndefined();
    expect((await rpcRaw("tools/list", {}, erinInA.token)).status).toBe(403);
    // Erin's own company still works.
    expect((await rpcRaw("tools/list", {}, erin.token)).status).toBe(200);
  });

  it("remove_member cannot reach another company's member, yourself, or the last admin", async () => {
    const cEmail = (await env.AUTH_DB.prepare("SELECT email FROM user WHERE id = ?1").bind(c.id).first<{ email: string }>())!.email;
    const aEmail = (await env.AUTH_DB.prepare("SELECT email FROM user WHERE id = ?1").bind(a.id).first<{ email: string }>())!.email;
    const other = (await callTool(a, "remove_member", { email: cEmail })).result!;
    const nobody = (await callTool(a, "remove_member", { email: "nobody-at-all@example.com" })).result!;
    expect(other.content![0]!.text.replace(cEmail, "E")).toBe(nobody.content![0]!.text.replace("nobody-at-all@example.com", "E"));
    expect((await callTool(a, "remove_member", { email: aEmail })).result!.content![0]!.text).toContain("yourself");
    // C is still a member of C.
    expect((await rpcRaw("tools/list", {}, c.token)).status).toBe(200);
  });

  it("a demoted admin loses admin tools on the next call", async () => {
    const boss = await newUserWithSales("boss");
    expect((await callTool(boss, "update_company_settings", { sales_threshold: 1 })).result!.isError).toBeUndefined();
    await env.AUTH_DB.prepare("UPDATE member SET role = 'member' WHERE userId = ?1 AND organizationId = ?2").bind(boss.id, boss.orgId).run();
    expect((await callTool(boss, "update_company_settings", { sales_threshold: 2 })).result!.isError).toBe(true);
  });
});

describe("invitations", () => {
  /** A browser that keeps cookies, like the one in oauth-flow.test.ts. */
  function browser() {
    const jar = new Map<string, string>();
    return async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers);
      headers.set("origin", BASE);
      headers.set("content-type", "application/json");
      if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
      const res = await exports.default.fetch(`${BASE}${path}`, { ...init, headers, redirect: "manual" });
      for (const cookie of res.headers.getSetCookie()) {
        const [pair] = cookie.split(";");
        const [k, ...v] = pair!.split("=");
        jar.set(k!, v.join("="));
      }
      return res;
    };
  }

  it("only the invited person, signed in with a VERIFIED matching email, can accept", async () => {
    const email = `invitee-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const inv = (await callTool(a, "invite_member", { email, role: "member" })).result!;
    expect(inv.isError, inv.content?.[0]?.text).toBeUndefined();
    const invitationId = inv.structuredContent.invitation_id as string;
    expect(inv.structuredContent.accept_url).toBe(`${BASE}/accept-invitation?id=${invitationId}`);
    // A second invitation to the same email is refused while the first is pending.
    expect((await callTool(a, "invite_member", { email })).result!.isError).toBe(true);

    // A stranger with the link cannot accept it.
    const stranger = browser();
    await stranger("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ name: "S", email: `stranger-${Date.now()}@example.com`, password: "correct-horse-battery" }) });
    expect((await stranger("/api/auth/organization/accept-invitation", { method: "POST", body: JSON.stringify({ invitationId }) })).ok).toBe(false);

    // The right person, email NOT verified yet: refused.
    const invitee = browser();
    expect((await invitee("/api/auth/sign-up/email", { method: "POST", body: JSON.stringify({ name: "I", email, password: "correct-horse-battery" }) })).ok).toBe(true);
    expect((await invitee(`/accept-invitation?id=${invitationId}`)).status).toBe(200);
    expect((await invitee("/api/auth/organization/accept-invitation", { method: "POST", body: JSON.stringify({ invitationId }) })).ok).toBe(false);

    // Once the email is verified (by hand here; by SSO or email in a later step): accepted.
    await env.AUTH_DB.prepare("UPDATE user SET emailVerified = 1 WHERE email = ?1").bind(email).run();
    const accept = await invitee("/api/auth/organization/accept-invitation", { method: "POST", body: JSON.stringify({ invitationId }) });
    expect(accept.ok, await accept.clone().text()).toBe(true);
    const row = await env.AUTH_DB.prepare("SELECT m.role FROM member m JOIN user u ON u.id = m.userId WHERE u.email = ?1 AND m.organizationId = ?2")
      .bind(email, a.orgId)
      .first<{ role: string }>();
    expect(row?.role).toBe("member");
  });

  it("the accept page needs a sign-in and a well-formed id", async () => {
    const anon = browser();
    expect((await anon("/accept-invitation?id=abc")).status).toBe(401);
    expect((await anon("/accept-invitation?id=../../x")).status).toBe(400);
  });
});
