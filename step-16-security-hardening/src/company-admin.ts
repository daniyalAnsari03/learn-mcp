// invite_member and remove_member: the rules (plain TypeScript), and the
// edge that writes them through Better Auth's own database adapter.
//
// Why the adapter and not the organization plugin's endpoints: those expect
// a signed-in BROWSER session, but tools are called with the connector's
// OAuth token. So the tool checks the caller's admin role itself (from the
// membership re-read on THIS request) and writes the same rows the plugin
// would, scoped to the caller's company from the token.

import { z } from "zod";
import { confirmationFields } from "./confirm";
import { createAuth } from "./auth";
import { assertSafeId, isAdmin, type TenantContext } from "./tenant";

export const INVITATION_DAYS = 2;

export const inviteMemberInput = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()).describe("Email of the person to invite."),
  role: z.enum(["member", "admin"]).default("member").describe("Their role in your company. Defaults to member."),
});
export type InviteMemberInput = z.output<typeof inviteMemberInput>;

export const removeMemberInput = z.object({
  email: z.email().max(254).transform((e) => e.toLowerCase()).describe("Email of the member to remove from your company."),
  // Step 16: the two-call confirmation fallback (confirm.ts).
  ...confirmationFields,
});

/** What the rules need from the auth database. Every method is scoped to one company. */
export interface CompanyAdminStore {
  memberByEmail(orgId: string, email: string): Promise<{ userId: string; role: string } | null>;
  pendingInvitation(orgId: string, email: string): Promise<boolean>;
  createInvitation(args: { orgId: string; email: string; role: string; inviterId: string; expiresAt: Date }): Promise<string>;
  adminCount(orgId: string): Promise<number>;
  removeMember(orgId: string, userId: string): Promise<void>;
}

/** A problem the caller can fix, or a refusal. Shown to the model as a recoverable error. */
export class AdminError extends Error {}

function requireAdmin(ctx: TenantContext): void {
  if (!isAdmin(ctx.role)) throw new AdminError("Not allowed (403): only company admins can do this. Ask an admin of your company.");
}

export async function inviteMember(store: CompanyAdminStore, ctx: TenantContext, input: InviteMemberInput, baseUrl: string, now = new Date()) {
  requireAdmin(ctx);
  const orgId = assertSafeId("orgId", ctx.orgId);
  if (await store.memberByEmail(orgId, input.email)) throw new AdminError(`${input.email} is already a member of your company.`);
  if (await store.pendingInvitation(orgId, input.email)) throw new AdminError(`${input.email} already has a pending invitation.`);
  const expiresAt = new Date(now.getTime() + INVITATION_DAYS * 24 * 3600 * 1000);
  const id = await store.createInvitation({ orgId, email: input.email, role: input.role, inviterId: ctx.userId, expiresAt });
  return {
    invitation_id: id,
    email: input.email,
    role: input.role,
    expires_at: expiresAt.toISOString(),
    accept_url: `${baseUrl}/accept-invitation?id=${encodeURIComponent(id)}`,
  };
}

export async function removeMember(store: CompanyAdminStore, ctx: TenantContext, email: string) {
  requireAdmin(ctx);
  const orgId = assertSafeId("orgId", ctx.orgId);
  const member = await store.memberByEmail(orgId, email);
  // Same answer whether the person does not exist or is in another company.
  if (!member) throw new AdminError(`${email} is not a member of your company.`);
  if (member.userId === ctx.userId) throw new AdminError("You cannot remove yourself. Ask another admin to do it.");
  if (isAdmin(member.role) && (await store.adminCount(orgId)) <= 1) throw new AdminError("That is the last admin of your company; make someone else admin first.");
  await store.removeMember(orgId, member.userId);
  return { removed: email, effective: "now: their next call to this server is refused" };
}

export const inviteOutput = z.object({ invitation_id: z.string(), email: z.string(), role: z.string(), expires_at: z.string(), accept_url: z.string() });
export const removeOutput = z.object({ removed: z.string(), effective: z.string() });

// ---------------------------------------------------------------- the edge

type Where = { field: string; value: unknown; operator?: string }[];
type Adapter = {
  findOne<T>(args: { model: string; where: Where }): Promise<T | null>;
  count(args: { model: string; where: Where }): Promise<number>;
  create<T>(args: { model: string; data: Record<string, unknown> }): Promise<T>;
  deleteMany(args: { model: string; where: Where }): Promise<number>;
};

/** The CompanyAdminStore on Better Auth's adapter (D1). Every query names the company. */
export function betterAuthAdminStore(env: Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">): CompanyAdminStore {
  const adapter = async () => (await createAuth(env).$context).adapter as unknown as Adapter;
  return {
    async memberByEmail(orgId, email) {
      const a = await adapter();
      const user = await a.findOne<{ id: string }>({ model: "user", where: [{ field: "email", value: email }] });
      if (!user) return null;
      const member = await a.findOne<{ userId: string; role: string }>({
        model: "member",
        where: [{ field: "organizationId", value: orgId }, { field: "userId", value: user.id }],
      });
      return member ? { userId: member.userId, role: member.role } : null;
    },
    async pendingInvitation(orgId, email) {
      const a = await adapter();
      const n = await a.count({
        model: "invitation",
        where: [{ field: "organizationId", value: orgId }, { field: "email", value: email }, { field: "status", value: "pending" }, { field: "expiresAt", value: new Date(), operator: "gt" }],
      });
      return n > 0;
    },
    async createInvitation({ orgId, email, role, inviterId, expiresAt }) {
      const a = await adapter();
      const row = await a.create<{ id: string }>({
        model: "invitation",
        data: { organizationId: orgId, email, role, status: "pending", expiresAt, inviterId, createdAt: new Date() },
      });
      return row.id;
    },
    async adminCount(orgId) {
      const a = await adapter();
      return a.count({ model: "member", where: [{ field: "organizationId", value: orgId }, { field: "role", value: ["admin", "owner"], operator: "in" }] });
    },
    async removeMember(orgId, userId) {
      const a = await adapter();
      await a.deleteMany({ model: "member", where: [{ field: "organizationId", value: orgId }, { field: "userId", value: userId }] });
    },
  };
}
