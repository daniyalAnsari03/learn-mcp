import { env } from "cloudflare:workers";
import { createMcpHandler } from "agents/mcp/server";
import { d1MembershipStore } from "./membership-d1";
import { createServer } from "./server";
import { principalSchema, type Principal } from "./tenant";

/** Reads the Principal that mcp-route.ts attached after verifying the token, and checks it again. */
function principalFrom(extra: Record<string, unknown> | undefined): Principal {
  // This cannot fail if /mcp is only reached through mcp-route.ts, but if
  // someone wires it wrongly, refuse instead of serving without an identity.
  const parsed = principalSchema.safeParse(extra?.principal);
  if (!parsed.success) throw new Error("No valid verified principal on this request");
  return parsed.data;
}

// Created ONCE when the Worker starts. It keeps no notes or user data: it
// remembers the factory, and calls it to build a fresh server per request,
// for the user whose verified token came with that request.
//
// No list-changed notifications in step 4: a notification would be sent to
// every open stream on this handler, including other companies' users.
export const handler = createMcpHandler(
  (ctx) => createServer({ principal: principalFrom(ctx.authInfo?.extra), members: d1MembershipStore(env.AUTH_DB) }),
  { route: "/mcp" },
);
