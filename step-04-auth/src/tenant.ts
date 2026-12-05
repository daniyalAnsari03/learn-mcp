// Who is calling, and which company they are acting for. Plain TypeScript:
// it never touches Cloudflare bindings, so it is easy to test.
//
// The company (orgId) and user (userId) come ONLY from the verified access
// token. The role is looked up in the membership table on every request, so
// removing or demoting someone takes effect on their very next call.

import { z } from "zod";

export type Role = "admin" | "member";

export type Principal = {
  orgId: string;
  userId: string;
  role: Role;
};

/** The shape and id format of a Principal, checked again where the MCP server is built. */
export const principalSchema = z.object({
  orgId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  userId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
  role: z.enum(["admin", "member"]),
});

/** Where memberships are read from. D1 in production, a fake in tests. */
export interface MembershipStore {
  /** The user's role in that company, or null when they are not a member. */
  getRole(orgId: string, userId: string): Promise<string | null>;
  /** Everyone in the company. Always scoped to one orgId. */
  listMembers(orgId: string): Promise<CompanyMember[]>;
}

export type CompanyMember = { userId: string; name: string; email: string; role: string };

// Better Auth ids are letters, digits, "_" and "-". Refusing anything else
// means an id can never contain ":" and so can never break out of its own
// slot in a key such as org:<orgId>:user:<userId>:note:<id>.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function assertSafeId(label: string, value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new Error(`Unsafe ${label} in tenant key`);
  return value;
}

/** Every KV key, cache entry and log field for a company starts with this. */
export function orgPrefix(orgId: string): string {
  return `org:${assertSafeId("orgId", orgId)}:`;
}

/** The prefix for ONE user's notes inside ONE company. */
export function userNotePrefix({ orgId, userId }: Pick<Principal, "orgId" | "userId">): string {
  return `${orgPrefix(orgId)}user:${assertSafeId("userId", userId)}:note:`;
}

export function noteKey(scope: Pick<Principal, "orgId" | "userId">, noteId: string): string {
  return userNotePrefix(scope) + assertSafeId("noteId", noteId);
}

/** Admin rights. "owner" is Better Auth's top role; we treat it like admin. */
export function isAdmin(role: string): boolean {
  return role === "admin" || role === "owner";
}

/**
 * Turns the verified token claims into a Principal.
 * Returns null when the token names no company, or the user is no longer a
 * member of it. The caller must then refuse the request.
 */
export async function resolvePrincipal(
  store: MembershipStore,
  claims: { sub?: unknown; org_id?: unknown },
): Promise<Principal | null> {
  const { sub, org_id } = claims;
  if (typeof sub !== "string" || typeof org_id !== "string") return null;
  if (!SAFE_ID.test(sub) || !SAFE_ID.test(org_id)) return null;
  const role = await store.getRole(org_id, sub);
  if (role === null) return null;
  return { orgId: org_id, userId: sub, role: isAdmin(role) ? "admin" : "member" };
}

export type Company = { id: string; name: string };

/**
 * Which company is this connection for? The one picked in this session if the
 * user really belongs to it, otherwise their only company. With several
 * companies and no valid pick, there is no answer (null): the user must choose.
 * Used both to write the token's org_id and to show the name on the consent page,
 * so the two can never disagree.
 */
export function pickCompany(companies: Company[], activeId: string | null | undefined): Company | null {
  const active = companies.find((c) => c.id === activeId);
  if (active) return active;
  return companies.length === 1 ? companies[0]! : null;
}
