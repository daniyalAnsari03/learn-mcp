import { env, exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { BASE, rpcRaw } from "./helpers";

// The whole sign-in, as Claude or ChatGPT would run it, with a real browser
// replaced by fetch calls: authorize -> sign up -> (company) -> consent ->
// code -> token -> /mcp. The only thing faked is the client registration
// (we insert the client directly, because a real client is fetched from its
// own https URL).

const REDIRECT = "https://client.example.com/callback";

function b64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function pkce() {
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  return { verifier, challenge };
}

/** Keeps cookies between calls, like a browser. */
function browser() {
  const jar = new Map<string, string>();
  return async (url: string, init: RequestInit = {}) => {
    const headers = new Headers(init.headers);
    headers.set("origin", BASE);
    if (jar.size) headers.set("cookie", [...jar].map(([k, v]) => `${k}=${v}`).join("; "));
    const res = await exports.default.fetch(url, { ...init, headers, redirect: "manual" });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [k, ...v] = pair!.split("=");
      jar.set(k!, v.join("="));
    }
    return res;
  };
}

async function runFlow(opts: { breakCompany: boolean }) {
  {
    const clientId = `test-client-${crypto.randomUUID().slice(0, 8)}`;
    await env.AUTH_DB.prepare(
      `INSERT INTO oauthClient (id, clientId, name, redirectUris, tokenEndpointAuthMethod, grantTypes, responseTypes, scopes, requirePKCE, skipConsent, applicationType, createdAt, updatedAt)
       VALUES (?1, ?2, 'Test client', ?3, 'none', ?4, ?5, ?6, 1, 0, 'web', ?7, ?7)`,
    )
      .bind(crypto.randomUUID(), clientId, JSON.stringify([REDIRECT]), JSON.stringify(["authorization_code", "refresh_token"]), JSON.stringify(["code"]), JSON.stringify(["openid", "offline_access", "mcp:tools", "stockroom:read", "stockroom:write"]), new Date().toISOString())
      .run();
    // Link the client to our /mcp resource, as the mcp() plugin does for clients it registers itself.
    await env.AUTH_DB.prepare("INSERT OR IGNORE INTO oauthResource (id, identifier, name, createdAt, updatedAt) VALUES (?1, ?2, 'mcp', ?3, ?3)")
      .bind(crypto.randomUUID(), `${BASE}/mcp`, new Date().toISOString()).run();
    await env.AUTH_DB.prepare("INSERT INTO oauthClientResource (id, clientId, resourceId, createdAt) VALUES (?1, ?2, ?3, ?4)")
      .bind(crypto.randomUUID(), clientId, `${BASE}/mcp`, new Date().toISOString()).run();
    const { verifier, challenge } = await pkce();
    const fetchAs = browser();

    // 1. The client sends the user to authorize.
    const authorizeUrl = new URL(`${BASE}/api/auth/oauth2/authorize`);
    for (const [k, v] of Object.entries({
      response_type: "code", client_id: clientId, redirect_uri: REDIRECT, scope: "openid offline_access mcp:tools stockroom:read stockroom:write",
      code_challenge: challenge, code_challenge_method: "S256", state: "xyz", resource: `${BASE}/mcp`,
    })) authorizeUrl.searchParams.set(k, v);
    const first = await fetchAs(authorizeUrl.toString());
    expect(first.status).toBe(302);
    const loginUrl = new URL(first.headers.get("location")!, BASE);
    expect(loginUrl.pathname).toBe("/sign-in");

    // 2. The sign-in page is served, then the user creates an account, passing the signed query along.
    expect((await fetchAs(loginUrl.toString())).status).toBe(200);
    const oauthQuery = loginUrl.search.slice(1);
    const up = await fetchAs(`${BASE}/api/auth/sign-up/email`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Zara", email: `zara-${crypto.randomUUID().slice(0, 6)}@example.com`, password: "correct-horse-battery", oauth_query: oauthQuery }),
    });
    expect(up.status).toBe(200);
    const upBody = (await up.json()) as { redirect?: boolean; url?: string };
    expect(upBody.url, JSON.stringify(upBody)).toBeTruthy();

    if (opts.breakCompany) {
      // Simulate the sign-up hook failing after the user was created: no company, no membership.
      const user = await env.AUTH_DB.prepare("SELECT id FROM user ORDER BY createdAt DESC LIMIT 1").first<{ id: string }>();
      const orgs = await env.AUTH_DB.prepare("SELECT organizationId AS id FROM member WHERE userId = ?1").bind(user!.id).all<{ id: string }>();
      await env.AUTH_DB.prepare("DELETE FROM member WHERE userId = ?1").bind(user!.id).run();
      for (const o of orgs.results) await env.AUTH_DB.prepare("DELETE FROM organization WHERE id = ?1").bind(o.id).run();
    }

    let next = new URL(upBody.url!, BASE);
    if (opts.breakCompany) {
      // Start the sign-in again with the same browser session: the flow must notice there is no company and create one.
      const again = await fetchAs(authorizeUrl.toString());
      next = new URL(again.headers.get("location")!, BASE);
    }

    // 3. Single company, so we go straight to the consent page.
    let hops = 0;
    while (next.pathname.startsWith("/api/auth/oauth2/") && hops++ < 5) {
      const r = await fetchAs(next.toString());
      next = new URL(r.headers.get("location")!, BASE);
    }
    expect(next.pathname).toBe("/consent");
    const consentPageRes = await fetchAs(next.toString());
    expect(consentPageRes.status).toBe(200);
    const consentHtml = await consentPageRes.text();
    expect(consentHtml).toContain("Test client");
    // The consent page names the company that will be approved: the founder's personal company.
    expect(consentHtml).toContain("Zara&#39;s company");

    // 4. The user clicks Allow.
    const consent = await fetchAs(`${BASE}/api/auth/oauth2/consent`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ accept: true, oauth_query: next.search.slice(1) }),
    });
    expect(consent.status).toBe(200);
    const done = (await consent.json()) as { url: string };
    const back = new URL(done.url);
    expect(back.origin + back.pathname).toBe(REDIRECT);
    expect(back.searchParams.get("state")).toBe("xyz");
    const code = back.searchParams.get("code")!;

    // 5. The client swaps the code for a token.
    const tokenRes = await exports.default.fetch(`${BASE}/api/auth/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: REDIRECT, client_id: clientId, code_verifier: verifier, resource: `${BASE}/mcp` }),
    });
    const tokens = (await tokenRes.json()) as { access_token?: string };
    expect(tokenRes.status, JSON.stringify(tokens)).toBe(200);

    // 6. The token carries the company, and /mcp accepts it.
    const payload = JSON.parse(atob(tokens.access_token!.split(".")[1]!.replace(/-/g, "+").replace(/_/g, "/")));
    expect(payload.org_id).toBeTruthy();
    expect([payload.aud].flat()).toContain(`${BASE}/mcp`);
    // Step 16: the per-tool scopes are in the token.
    expect(String(payload.scope).split(" ")).toEqual(expect.arrayContaining(["mcp:tools", "stockroom:read", "stockroom:write"]));
    const r = await rpcRaw("tools/call", { name: "answer_business_question", arguments: { question: "average_order_value" } }, tokens.access_token!, "answer_business_question");
    expect(r.status).toBe(200);
    expect(r.body.result?.isError).toBeUndefined();
    const members = await rpcRaw("tools/call", { name: "list_company_members", arguments: {} }, tokens.access_token!, "list_company_members");
    expect(members.body.result?.structuredContent.members).toHaveLength(1); // the founder is admin of the personal company
  }
}

describe("OAuth sign-in end to end", () => {
  it("issues a token whose org_id comes from the chosen company, and /mcp accepts it", async () => {
    await runFlow({ breakCompany: false });
  });

  it("repairs a sign-up that stopped half-way: a user with no company gets a personal one at sign-in", async () => {
    await runFlow({ breakCompany: true });
  });
});
