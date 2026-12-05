import { requireMcpAuth } from "@better-auth/mcp";
import { createAuth, mcpResource } from "./auth";
import { handler } from "./handler";
import { d1MembershipStore } from "./membership-d1";
import { resolvePrincipal } from "./tenant";

function forbidden(message: string): Response {
  return Response.json({ jsonrpc: "2.0", error: { code: -32003, message }, id: null }, { status: 403 });
}

/**
 * The only way into /mcp:
 *  1. requireMcpAuth checks the bearer token (signature, issuer, audience, expiry)
 *     and answers 401 + discovery info when it is missing or bad.
 *  2. We read the company and user from the verified claims, then check in D1
 *     that the user is STILL a member and read their CURRENT role.
 *  3. Only then does the MCP handler run, with that Principal attached.
 */
export function handleMcpRequest(request: Request, env: Env): Promise<Response> {
  const auth = createAuth(env);
  const protectedHandler = requireMcpAuth(
    auth,
    async (req, claims) => {
      const principal = await resolvePrincipal(d1MembershipStore(env.AUTH_DB), claims);
      if (!principal) {
        return forbidden("This sign-in is not a member of a company any more. Disconnect and connect the server again.");
      }
      const scopes = typeof claims.scope === "string" ? claims.scope.split(" ") : [];
      return handler.fetch(req, {
        authInfo: {
          token: "", // never pass the raw token on to tools
          clientId: typeof claims.azp === "string" ? claims.azp : "unknown",
          scopes,
          extra: { principal },
        },
      });
    },
    // A token without the mcp:tools scope gets 403 insufficient_scope, so a
    // token issued for something else (sign-in only) cannot call tools.
    { resource: mcpResource(env), requiredScopes: ["mcp:tools"] },
  );
  return protectedHandler(request);
}
