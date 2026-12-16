import { betterAuth } from "better-auth";
import { jwt, organization } from "better-auth/plugins";
import { mcp } from "@better-auth/mcp";
import { cimd } from "@better-auth/cimd";
import { fetchClientMetadataResource } from "./cimd-fetch";
import { companiesOfUser } from "./membership-d1";
import { pickCompany } from "./tenant";
import { RESOURCE_SCOPES } from "./scopes";
import { cleanText } from "./tool-guard";

/**
 * Step 16: a display name is text an outsider writes, later shown to admins
 * and to the model. Keep it a short, plain line: no control or bidi
 * characters, at most 80 characters.
 */
export function cleanDisplayName(name: unknown, email: string): string {
  const plain = cleanText(typeof name === "string" ? name : "").replace(/\s+/g, " ").trim().slice(0, 80);
  return plain || email.split("@")[0]!.slice(0, 80);
}

/** Where the MCP endpoint lives. Tokens are issued for exactly this URL. */
export function mcpResource(env: Pick<Env, "BETTER_AUTH_URL">): string {
  return `${baseUrl(env)}/mcp`;
}

/**
 * The public URL of this Worker, checked once: https (or localhost for dev),
 * no path, query or credentials, and no trailing slash. The OAuth issuer, the
 * resource URL and the token audience are all built from this one value, so
 * they cannot drift apart.
 */
export function baseUrl(env: Pick<Env, "BETTER_AUTH_URL">): string {
  const url = new URL(env.BETTER_AUTH_URL);
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) throw new Error("BETTER_AUTH_URL must be https (or http://localhost)");
  if (url.username || url.password || url.search || url.hash || (url.pathname !== "/" && url.pathname !== "")) {
    throw new Error("BETTER_AUTH_URL must be only the origin, for example https://name.workers.dev");
  }
  return url.origin;
}

/** R4: the edge (index.ts) asks here whether the sign-in secret is set, instead of reading it from env itself. */
export function authSecretConfigured(env: Pick<Env, "BETTER_AUTH_SECRET">): boolean {
  return Boolean(env.BETTER_AUTH_SECRET);
}

/**
 * Builds the Better Auth instance. It is cheap and keeps no state of its own
 * (users, sessions and clients are all in D1), so we build one per request
 * because Worker bindings only exist inside a request.
 */
export function createAuth(env: Pick<Env, "AUTH_DB" | "BETTER_AUTH_SECRET" | "BETTER_AUTH_URL">) {
  const db = env.AUTH_DB;

  // Declared with an explicit type for the one call the hook below makes on
  // `auth`, because the hook is inside the config that creates `auth`.
  type CompanyApi = {
    createOrganization(args: { body: { name: string; slug: string; userId: string } }): Promise<unknown>;
  };

  /**
   * Gives a user a personal company, but only if they have none. Safe to call
   * again: the sign-up hook calls it, and so does the sign-in flow, in case the
   * hook failed half-way (for example a D1 hiccup) and left the user with no company.
   */
  async function ensurePersonalCompany(userId: string): Promise<void> {
    if ((await companiesOfUser(db, userId)).length > 0) return;
    const user = await db.prepare("SELECT name, email FROM user WHERE id = ?1").bind(userId).first<{ name: string; email: string }>();
    if (!user) return;
    await (auth.api as unknown as CompanyApi).createOrganization({
      body: { name: `${user.name || user.email}'s company`, slug: `personal-${crypto.randomUUID().slice(0, 12)}`, userId },
    });
  }

  const auth = betterAuth({
    appName: "Stockroom sales",
    baseURL: baseUrl(env),
    secret: env.BETTER_AUTH_SECRET,
    database: db,
    // The jwt plugin has a /token route that would hand browser sessions a
    // JWT signed with the same key as access tokens. Clients use
    // /oauth2/token instead, so turn the route off.
    disabledPaths: ["/token"],
    emailAndPassword: { enabled: true, minPasswordLength: 10, maxPasswordLength: 128 },
    // Better Auth's own rate limiter, kept in D1 (a Worker's memory is not
    // shared between requests, so a memory limiter would not limit anything).
    rateLimit: { enabled: true, storage: "database" },
    advanced: { ipAddress: { ipAddressHeaders: ["cf-connecting-ip"] } },
    databaseHooks: {
      user: {
        create: {
          // Step 16: the name is cleaned before it is stored.
          before: async (user) => ({ data: { ...user, name: cleanDisplayName(user.name, user.email) } }),
          // First sign-in: every new user gets a personal company and is its admin.
          after: async (user) => {
            await ensurePersonalCompany(user.id);
          },
        },
      },
      session: {
        create: {
          // Start each session in the user's first company, so a user with
          // one company never sees a "choose a company" screen.
          before: async (session) => {
            const row = await db
              .prepare("SELECT organizationId FROM member WHERE userId = ?1 ORDER BY createdAt LIMIT 1")
              .bind(session.userId)
              .first<{ organizationId: string }>();
            return { data: { ...session, activeOrganizationId: row?.organizationId ?? null } };
          },
        },
      },
    },
    plugins: [
      // Companies, members and roles. The person who creates a company is its admin.
      // Step 7: an invitation is accepted only by a signed-in user whose
      // VERIFIED email matches it. The server sends no email, so a leaked
      // accept link alone never lets a stranger in (see TENANCY.md).
      organization({ creatorRole: "admin", allowUserToCreateOrganization: false, requireEmailVerificationOnInvitation: true, invitationExpiresIn: 2 * 24 * 3600 }),
      // Signs the access tokens (JWTs). Keys live in D1.
      jwt({ disableSettingJwtHeader: true }),
      // mcp() IS the OAuth server (it wraps Better Auth's OAuth provider).
      mcp({
        loginPage: "/sign-in",
        consentPage: "/consent",
        resource: mcpResource(env),
        // Step 16: per-tool scopes (scopes.ts): stockroom:read and stockroom:write.
        scopes: ["openid", "profile", "email", "offline_access", ...RESOURCE_SCOPES],
        // Only the browser sign-in flow. No client_credentials: nobody here is a machine.
        grantTypes: ["authorization_code", "refresh_token"],
        // Which company is this connection for? Chosen after sign-in, then
        // written into the token as org_id. The server trusts only this claim.
        postLogin: {
          page: "/select-company",
          // Ask only when there is a real choice: more than one company and none picked yet.
          shouldRedirect: async ({ session, isContinuation }) => {
            await ensurePersonalCompany(session.userId); // repairs a sign-up that stopped half-way
            const companies = await companiesOfUser(db, session.userId);
            if (companies.length === 1) return false;
            return !isContinuation || !pickCompany(companies, session.activeOrganizationId as string | null);
          },
          // The company for this connection (see pickCompany). Never from the request.
          consentReferenceId: async ({ session }) => {
            await ensurePersonalCompany(session.userId);
            const company = pickCompany(await companiesOfUser(db, session.userId), session.activeOrganizationId as string | null);
            if (!company) throw new Error("No company chosen for this connection");
            return company.id;
          },
        },
        // The consent's reference (the chosen company) goes into the token.
        customAccessTokenClaims: ({ referenceId }) => (referenceId ? { org_id: referenceId } : {}),
      }),
      // Client ID Metadata Documents: how Claude and ChatGPT introduce themselves.
      cimd({ fetchClientMetadataResource, metadataProfile: "mcp-2026-07-28" }),
    ],
  });

  return auth;
}

export type Auth = ReturnType<typeof createAuth>;
