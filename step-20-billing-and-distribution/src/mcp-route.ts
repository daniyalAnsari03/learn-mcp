import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, mcpResource } from "./auth";
import { handler } from "./handler";
import { d1MembershipStore } from "./membership-d1";
import { neonTenantDirectory } from "./tenant-directory";
import { resolveTenant } from "./tenant";
import { RESOURCE_SCOPES, SCOPE_TOOLS } from "./scopes";

function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", error: { code: -32003, message }, id: null }, { status: 403 });
}

/**
 * The only way into /mcp:
 *  1. requireMcpAuth checks the bearer token (signature, issuer, audience, expiry)
 *     and answers 401 + discovery info when it is missing or bad.
 *  2. We read the company and user from the verified claims, then check in D1
 *     that the user is STILL a member and read their CURRENT role.
 *  3. We read the company's tier (shared or dedicated) from the tenant directory.
 *  4. Only then does the MCP handler run, with that ONE tenant context attached.
 */
export function handleMcpRequest(request: Request, env: Env): Promise<Response> {
  const auth = createAuth(env);
  const protectedHandler = requireMcpAuth(
    auth,
    async (req, claims) => {
      let tenant;
      try {
        tenant = await resolveTenant(d1MembershipStore(env.AUTH_DB), neonTenantDirectory(), claims);
      } catch (error) {
        console.error("[mcp-route] tenant lookup failed", (error as { code?: string }).code ?? (error as Error).name);
        return Response.json({ jsonrpc: "2.0", error: { code: -32603, message: "The server could not load your company. Try again in a moment." }, id: null }, { status: 503 });
      }
      if (!tenant) {
        return forbidden("This sign-in is not a member of a company any more. Disconnect and connect the server again.");
      }
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
      return handler.fetch(req, {
        authInfo: {
          token: "", // never pass the raw token on to tools (no token passthrough)
          clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
          scopes,
          // Step 16: where a 403 insufficient_scope challenge points clients for step-up.
          resourceMetadataUrl: `${new URL(mcpResource(env)).origin}/.well-known/oauth-protected-resource/mcp`,
          extra: { tenant },
        },
      });
    },
    // A token without the mcp:tools scope gets 403 insufficient_scope, so a
    // token issued for something else (sign-in only) cannot call tools.
    // Step 16: the 401 challenge names ALL our scopes, so a client asks for
    // stockroom:read and stockroom:write at the first connect; each tool then
    // checks its own (scopes.ts).
    { resource: mcpResource(env), requiredScopes: [SCOPE_TOOLS], challengeScopes: [...RESOURCE_SCOPES] },
  );
  return protectedHandler(request);
}
