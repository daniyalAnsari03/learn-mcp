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
  /** The companies one user belongs to (id and name). Always scoped to one userId. */
  companiesOf(userId: string): Promise<Company[]>;
}

export type CompanyMember = { userId: string; name: string; email: string; role: string };

// Better Auth ids are letters, digits, "_" and "-". Refusing anything else
// means an id can never contain ":" and so can never break out of its own
// slot in a key such as org:<orgId>:..., and is always a plain value in SQL.
const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/;

export function assertSafeId(label: string, value: unknown): string {
  if (typeof value !== "string" || !SAFE_ID.test(value)) throw new Error(`Unsafe ${label} in tenant key`);
  return value;
}

/** Every KV key, cache entry and log field for a company starts with this. */
export function orgPrefix(orgId: string): string {
  return `org:${assertSafeId("orgId", orgId)}:`;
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

// ---------------------------------------------------------------------------
// Step 7: ONE tenant context per request.
//
// mcp-route.ts builds it once, right after the token is verified, and every
// tool, resource and prompt handler receives it. Nothing in it comes from
// tool input.

/** Shared tables with row-level security (default), or the company's own database. */
export type Tier = "shared" | "dedicated";

export type TenantContext = Principal & {
  tier: Tier;
  /** For a dedicated company: the Hyperdrive binding of its own database. null when shared. */
  databaseBinding: string | null;
  /** A fresh id per request, for logs and for the envelope of background work. */
  requestId: string;
};

/** Binding names a dedicated company may point at. Anything else is refused. */
export const DEDICATED_BINDING = /^HYPERDRIVE_TENANT_[A-Z0-9_]{1,40}$/;

export const tenantContextSchema = principalSchema
  .extend({
    tier: z.enum(["shared", "dedicated"]),
    databaseBinding: z.string().regex(DEDICATED_BINDING).nullable(),
    requestId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  })
  .refine((c) => (c.tier === "dedicated") === (c.databaseBinding !== null), { message: "tier and databaseBinding disagree" });

/** Where a company's tier is looked up: the shared tenants table (cached), or a fake in tests. */
export interface TenantDirectory {
  placementOf(orgId: string): Promise<{ tier: Tier; databaseBinding: string | null }>;
}

/**
 * The full tenant context for one request: the Principal (company and user from
 * the verified token, role re-read from the membership table) plus the
 * company's tier. Returns null when the user is no longer a member, so the
 * caller refuses the request before any tool runs.
 */
export async function resolveTenant(
  members: MembershipStore,
  directory: TenantDirectory,
  claims: { sub?: unknown; org_id?: unknown },
  requestId: string = crypto.randomUUID(),
): Promise<TenantContext | null> {
  const principal = await resolvePrincipal(members, claims);
  if (!principal) return null;
  const placement = await directory.placementOf(principal.orgId);
  return { ...principal, ...placement, requestId };
}

// One rule for every name that carries a company. A part may not contain ":",
// so "org:A:" + parts can never be made to look like "org:B:...".
const KEY_PART = /^[A-Za-z0-9_.-]{1,64}$/;

/** A Workers KV key for this company: org:<orgId>:<part>:<part>... */
export function tenantKey(ctx: Pick<TenantContext, "orgId">, ...parts: string[]): string {
  if (parts.length === 0) throw new Error("tenantKey needs at least one part");
  for (const p of parts) if (!KEY_PART.test(p)) throw new Error("Unsafe part in tenant key");
  return `${orgPrefix(ctx.orgId)}${parts.join(":")}`;
}

/**
 * The name of a Durable Object.
 *   - "user" (default, step 11): org:<orgId>:user:<userId>, one per signed-in user.
 *   - "company" (step 20): org:<orgId>, one per company (its monthly usage counter).
 * The company scope needs no user id, and the user scope refuses a missing one,
 * so a forgotten userId can never silently fall back to the company object.
 */
export function tenantObjectName(ctx: Pick<TenantContext, "orgId"> & { userId?: string }, scope: "user" | "company" = "user"): string {
  if (scope === "company") return `org:${assertSafeId("orgId", ctx.orgId)}`;
  return `${orgPrefix(ctx.orgId)}user:${assertSafeId("userId", ctx.userId)}`;
}

/**
 * What every queue message, Workflow run, task and event carries (steps 12
 * to 15). The handler re-checks the user's membership and role before each
 * consequential action, never trusting what was true when the work began.
 */
export type TenantEnvelope = { orgId: string; userId: string; requestId: string };

export const tenantEnvelopeSchema = z.object({
  orgId: z.string().regex(SAFE_ID),
  userId: z.string().regex(SAFE_ID),
  requestId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
});

export function envelopeOf(ctx: Pick<TenantContext, "orgId" | "userId" | "requestId">): TenantEnvelope {
  return tenantEnvelopeSchema.parse({ orgId: ctx.orgId, userId: ctx.userId, requestId: ctx.requestId });
}

/** The start of every log line about a company: org:<orgId>:req:<requestId>: */
export function logPrefix(ctx: Pick<TenantContext, "orgId"> & { requestId?: string }): string {
  return `${orgPrefix(ctx.orgId)}req:${ctx.requestId ?? "none"}:`;
}
