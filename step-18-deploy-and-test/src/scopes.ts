// Step 16: OAuth SCOPES per tool (least privilege for the TOKEN).
//
// Three scopes for the /mcp resource:
//   mcp:tools        may talk to this MCP server at all (checked in mcp-route.ts)
//   stockroom:read   may call tools that only read
//   stockroom:write  may call tools that create, change or delete something
//
// A token is checked TWICE, by two different guards (defense in depth):
//   1. THE TOKEN (here): requireScopes() from MCP SDK v2. Before the tool
//      runs, the SDK compares the scopes in the verified token with the ones
//      this tool needs. Missing one -> HTTP 403 with
//      WWW-Authenticate: Bearer error="insufficient_scope", scope="...".
//      It checks ONLY the token's scope list. It knows nothing about companies,
//      members or roles.
//   2. THE PERSON (tenant.ts + each tool): the user's CURRENT role, re-read
//      from the membership table on every request. "Only admins may remove a
//      member" is a role rule, so it lives in the database, not in the token:
//      a token cannot be demoted, a membership row can.

import { requireScopes } from "@modelcontextprotocol/server";

export const SCOPE_TOOLS = "mcp:tools";
export const SCOPE_READ = "stockroom:read";
export const SCOPE_WRITE = "stockroom:write";

/** Every scope a client should ask for when it connects (the 401 challenge and the metadata list them). */
export const RESOURCE_SCOPES = [SCOPE_TOOLS, SCOPE_READ, SCOPE_WRITE] as const;

/** For tools that only read (readOnlyHint: true). */
export const READ_SCOPE = requireScopes(SCOPE_TOOLS, SCOPE_READ);
/** For tools that create, change or delete something. */
export const WRITE_SCOPE = requireScopes(SCOPE_TOOLS, SCOPE_WRITE);

/** The scopes a custom (non-tool) method needs, checked by hand because the SDK only checks tools, resources and prompts. */
export function hasScopes(granted: readonly string[], ...needed: string[]): boolean {
  return needed.every((s) => granted.includes(s));
}
