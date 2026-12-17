import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, newUser, rpcRaw, tokenFor } from "./helpers";

describe("/mcp needs a valid token", () => {
  it("answers 401 with discovery info when there is no token", async () => {
    const r = await rpcRaw("tools/list", {}, null);
    expect(r.status).toBe(401);
    const challenge = r.headers.get("www-authenticate") ?? "";
    expect(challenge).toContain("Bearer");
    expect(challenge).toContain("resource_metadata=");
    expect(challenge).toContain("/.well-known/oauth-protected-resource");
  });

  it("rejects a made-up token", async () => {
    expect((await rpcRaw("tools/list", {}, "not.a.jwt")).status).toBe(401);
  });

  it("rejects an expired token, and a token meant for another resource", async () => {
    const u = await newUser("alice");
    const past = Math.floor(Date.now() / 1000) - 3600;
    expect((await rpcRaw("tools/list", {}, await tokenFor(u.id, u.orgId, { iat: past - 60, exp: past }))).status).toBe(401);
    expect((await rpcRaw("tools/list", {}, await tokenFor(u.id, u.orgId, { aud: "https://other.example.com/mcp" }))).status).toBe(401);
  });

  it("rejects a token with another issuer", async () => {
    const u = await newUser("alice");
    expect((await rpcRaw("tools/list", {}, await tokenFor(u.id, u.orgId, { iss: "https://evil.example.com" }))).status).toBe(401);
  });

  it("serves tools/list to a signed-in member", async () => {
    const u = await newUser("alice");
    const r = await rpcRaw("tools/list", {}, u.token);
    expect(r.status).toBe(200);
    const names = (r.body.result!.tools as { name: string }[]).map((t) => t.name).sort();
    expect(names).toEqual(["add_policy_document", "add_to_draft", "answer_business_question", "approve_report", "bulk_import_orders", "clear_draft", "compare_designs", "create_order", "describe_schema", "find_products", "generate_sales_report", "get_company_playbook", "get_company_settings", "get_import_status", "get_my_plan", "get_order", "get_report_status", "get_sales_summary", "invite_member", "list_audit_log", "list_company_members", "list_my_companies", "list_orders", "list_recent_events", "remove_member", "search_sales_policy", "show_order_form", "show_sales_dashboard", "start_sales_report", "submit_draft", "update_company_playbook", "update_company_settings", "upgrade_plan", "view_draft"]);
  });

  it("refuses a token without the mcp:tools scope with 403 insufficient_scope", async () => {
    const u = await newUser("alice");
    const r = await rpcRaw("tools/list", {}, await tokenFor(u.id, u.orgId, { scope: "openid email" }));
    expect(r.status).toBe(403);
    expect(r.headers.get("www-authenticate") ?? "").toContain("insufficient_scope");
  });

  it("refuses a token that names no company", async () => {
    const u = await newUser("alice");
    const r = await rpcRaw("tools/list", {}, await tokenFor(u.id, u.orgId, { org_id: undefined }));
    expect(r.status).toBe(403);
  });
});

describe("discovery documents", () => {
  it("publishes protected-resource metadata that points at our auth server", async () => {
    const res = await exports.default.fetch(`${BASE}/.well-known/oauth-protected-resource/mcp`);
    expect(res.status).toBe(200);
    const meta = (await res.json()) as { resource: string; authorization_servers: string[] };
    expect(meta.resource).toBe(`${BASE}/mcp`);
    expect(meta.authorization_servers[0]).toContain(BASE);
  });

  it("publishes authorization-server metadata with Client ID Metadata Document support and S256", async () => {
    const res = await exports.default.fetch(`${BASE}/.well-known/oauth-authorization-server/api/auth`);
    expect(res.status).toBe(200);
    const meta = (await res.json()) as Record<string, unknown>;
    expect(meta.client_id_metadata_document_supported).toBe(true);
    expect(meta.code_challenge_methods_supported).toContain("S256");
    // Dynamic Client Registration is off: no registration endpoint is advertised.
    expect(meta.registration_endpoint).toBeUndefined();
  });

  it("does not serve the jwt plugin's /token route to browser sessions", async () => {
    const res = await exports.default.fetch(`${BASE}/api/auth/token`);
    expect(res.status).toBe(404);
  });
});

describe("sign-up", () => {
  it("gives a new user a personal company in which they are admin, with no tool input needed", async () => {
    const u = await newUser("founder");
    const row = await env.AUTH_DB.prepare("SELECT role FROM member WHERE userId = ?1 AND organizationId = ?2").bind(u.id, u.orgId).first<{ role: string }>();
    expect(row?.role).toBe("admin");
  });

  it("refuses a short password", async () => {
    const res = await exports.default.fetch(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify({ name: "x", email: "short@example.com", password: "short" }),
    });
    expect(res.status).toBe(400);
  });
});
