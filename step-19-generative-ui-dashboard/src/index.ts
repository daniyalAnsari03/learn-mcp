import { verifyOAuthQueryParams, oauthProviderAuthServerMetadata, oauthProviderOpenIdConfigMetadata } from "@better-auth/oauth-provider";
import { authSecretConfigured, createAuth } from "./auth";
import { handleMcpRequest } from "./mcp-route";
import { confirmKeyConfigured } from "./handler";
import { companiesOfUser } from "./membership-d1";
import { pickCompany } from "./tenant";
import { consumeImportBatch } from "./import-queue";
import { consumeEventBatch, drainAfterImports, isEventsQueue } from "./event-queue";
// Step 11: The runtime finds the Durable Object class among the main module's exports.
export { UserState } from "./user-state-do";
// Step 13: and the Workflow class among them too (see "workflows" in cloudflare.config.ts).
export { SalesReportWorkflow } from "./report-workflow";
import { acceptInvitationPage, consentPage, selectCompanyPage, signInPage } from "./pages";

function newNonce(): string {
  return btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
}

/** Only the parts of the query that Better Auth signed, or null if it was changed. */
async function verifiedQuery(request: Request, secret: string): Promise<URLSearchParams | null> {
  const params = new URL(request.url).searchParams;
  const signed = new Set(["sig", "ba_param", ...params.getAll("ba_param")]);
  const query = new URLSearchParams([...params].filter(([key]) => signed.has(key))).toString();
  if (!(await verifyOAuthQueryParams(query, secret))) return null;
  return new URLSearchParams(query);
}

export default {
  async fetch(request, env): Promise<Response> {
    if (!authSecretConfigured(env) || !confirmKeyConfigured()) {
      return new Response("Sign-in configuration is incomplete.", { status: 503 });
    }
    const url = new URL(request.url);
    const path = url.pathname;

    // The protected /mcp endpoint: token required.
    if (path === "/mcp") return handleMcpRequest(request, env);

    const auth = createAuth(env);

    // Sign-in, tokens, companies: everything Better Auth serves.
    if (path.startsWith("/api/auth/")) return auth.handler(request);

    // Discovery documents that clients look for after their first 401.
    if (path.startsWith("/.well-known/oauth-protected-resource")) return auth.handler(request);
    if (path === "/.well-known/oauth-authorization-server/api/auth") return oauthProviderAuthServerMetadata(auth)(request);
    if (path === "/.well-known/openid-configuration/api/auth") return oauthProviderOpenIdConfigMetadata(auth)(request);

    if (request.method === "GET") {
      if (path === "/sign-in") return signInPage(newNonce());

      if (path === "/consent") {
        const { secret } = await auth.$context;
        const query = await verifiedQuery(request, secret);
        if (!query) return new Response("This sign-in link is invalid or has expired. Start again from your AI app.", { status: 400 });
        const client = await auth.api
          .getOAuthClientPublic({ query: { client_id: query.get("client_id") ?? "" }, headers: request.headers })
          .catch(() => null);
        if (!client) return new Response("Unknown app. Start again from your AI app.", { status: 400 });
        // The company is worked out exactly as for the token (pickCompany), so the name shown here is the one that gets approved.
        const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
        if (!session) return new Response("Please sign in first.", { status: 401 });
        const company = pickCompany(await companiesOfUser(env.AUTH_DB, session.user.id), session.session.activeOrganizationId);
        if (!company) return Response.redirect(new URL(`/select-company${url.search}`, url).toString(), 302);
        const scopes = (query.get("scope") ?? "").split(" ").filter(Boolean);
        return consentPage(newNonce(), client.client_name ?? "An app", company.name, scopes);
      }

      if (path === "/select-company") {
        // Needs a signed-in session; without one, send the user to sign in.
        const companies = await auth.api.listOrganizations({ headers: request.headers }).catch(() => null);
        if (!companies) return new Response("Please sign in first.", { status: 401 });
        return selectCompanyPage(newNonce(), companies.map((c) => ({ id: c.id, name: c.name })));
      }

      if (path === "/accept-invitation") {
        // Only for a signed-in browser session; the check that the email matches
        // and is verified happens in Better Auth when the button is pressed.
        const id = url.searchParams.get("id") ?? "";
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) return new Response("This invitation link is not valid.", { status: 400 });
        const session = await auth.api.getSession({ headers: request.headers }).catch(() => null);
        if (!session) return new Response("Please sign in first (with the email the invitation was sent to), then open this link again.", { status: 401 });
        return acceptInvitationPage(newNonce(), id);
      }

      if (path === "/") {
        return new Response("Stockroom sales MCP server. Connect it from your AI app using the /mcp URL.", { headers: { "content-type": "text/plain" } });
      }
    }

    return new Response("Not found", { status: 404 });
  },

  // Step 12: the CONSUMER of the order-imports queue and of its dead-letter
  // queue (see cloudflare.config.ts). The same Worker that serves /mcp.
  // Step 15: and of the events queue and its dead-letter queue.
  async queue(batch, _env, _ctx): Promise<void> {
    if (isEventsQueue(batch.queue)) return consumeEventBatch(batch);
    await consumeImportBatch(batch);
    // Imported orders wrote events to the outbox: ask for them to be published.
    await drainAfterImports(batch);
  },
} satisfies ExportedHandler<Env>;
