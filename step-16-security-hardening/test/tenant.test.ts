import { describe, expect, it } from "vitest";
import { baseUrl, mcpResource } from "../src/auth";
import { principalSchema, assertSafeId, orgPrefix, pickCompany, resolvePrincipal, type MembershipStore } from "../src/tenant";

const store = (roles: Record<string, string>): MembershipStore => ({
  getRole: async (orgId, userId) => roles[`${orgId}/${userId}`] ?? null,
  listMembers: async () => [],
  companiesOf: async () => [],
});

describe("tenant keys", () => {
  it("builds org:<orgId>: for every company key", () => {
    expect(orgPrefix("o1")).toBe("org:o1:");
  });

  it("refuses ids that could break out of their slot in a key", () => {
    for (const bad of ["a:b", "a/b", "", "x".repeat(200), "a b", "../x", "x'; DROP TABLE orders; --"]) {
      expect(() => assertSafeId("id", bad)).toThrow();
      expect(() => orgPrefix(bad)).toThrow();
    }
  });
});

describe("resolvePrincipal", () => {
  it("returns the company and user from the claims, and the role from the store", async () => {
    const p = await resolvePrincipal(store({ "o1/u1": "admin" }), { sub: "u1", org_id: "o1" });
    expect(p).toEqual({ orgId: "o1", userId: "u1", role: "admin" });
    expect(await resolvePrincipal(store({ "o1/u1": "member" }), { sub: "u1", org_id: "o1" })).toMatchObject({ role: "member" });
  });

  it("returns null when the user is not a member, or the claims are missing or odd", async () => {
    const s = store({ "o1/u1": "member" });
    expect(await resolvePrincipal(s, { sub: "u1", org_id: "o2" })).toBeNull();
    expect(await resolvePrincipal(s, { sub: "u1" })).toBeNull();
    expect(await resolvePrincipal(s, { org_id: "o1" })).toBeNull();
    expect(await resolvePrincipal(s, { sub: "u1", org_id: ["o1"] })).toBeNull();
    expect(await resolvePrincipal(s, { sub: "u1:x", org_id: "o1" })).toBeNull();
  });
});

describe("pickCompany", () => {
  const a = { id: "a", name: "A Ltd" };
  const b = { id: "b", name: "B Ltd" };
  it("uses the active company when the user belongs to it", () => {
    expect(pickCompany([a, b], "b")).toEqual(b);
  });
  it("uses the only company when there is just one", () => {
    expect(pickCompany([a], null)).toEqual(a);
    expect(pickCompany([a], "someone-elses")).toEqual(a);
  });
  it("has no answer with several companies and no valid pick, or with none", () => {
    expect(pickCompany([a, b], null)).toBeNull();
    expect(pickCompany([a, b], "not-mine")).toBeNull();
    expect(pickCompany([], "a")).toBeNull();
  });
});

describe("principalSchema", () => {
  it("accepts a good principal and refuses odd ids or roles", () => {
    expect(principalSchema.safeParse({ orgId: "o1", userId: "u1", role: "member" }).success).toBe(true);
    expect(principalSchema.safeParse({ orgId: "o:1", userId: "u1", role: "member" }).success).toBe(false);
    expect(principalSchema.safeParse({ orgId: "o1", userId: "u1", role: "owner" }).success).toBe(false);
    expect(principalSchema.safeParse({ orgId: "o1", userId: "", role: "admin" }).success).toBe(false);
    expect(principalSchema.safeParse(undefined).success).toBe(false);
  });
});

describe("base URL", () => {
  it("builds the resource URL from one normalised base", () => {
    expect(mcpResource({ BETTER_AUTH_URL: "https://x.workers.dev" } as never)).toBe("https://x.workers.dev/mcp");
    expect(baseUrl({ BETTER_AUTH_URL: "http://localhost:8787" } as never)).toBe("http://localhost:8787");
  });
  it("refuses a trailing path, plain http on a real host, or a query", () => {
    for (const bad of ["https://x.workers.dev/", "https://x.workers.dev/app", "http://x.workers.dev", "https://x.workers.dev?a=1", "not a url"]) {
      if (bad === "https://x.workers.dev/") continue; // a bare slash is just the origin
      expect(() => baseUrl({ BETTER_AUTH_URL: bad } as never), bad).toThrow();
    }
    expect(baseUrl({ BETTER_AUTH_URL: "https://x.workers.dev/" } as never)).toBe("https://x.workers.dev");
  });
});

describe("step 7: tenant context and helpers", () => {
  const ctx = { orgId: "org_A1", userId: "user-9", role: "member" as const, tier: "shared" as const, databaseBinding: null, requestId: "req-1" };

  it("tenantKey builds org:<orgId>:... and refuses parts that could break out", async () => {
    const { tenantKey } = await import("../src/tenant");
    expect(tenantKey(ctx, "settings")).toBe("org:org_A1:settings");
    expect(tenantKey(ctx, "cache", "v2")).toBe("org:org_A1:cache:v2");
    expect(() => tenantKey(ctx)).toThrow();
    for (const bad of ["a:b", "", "x y", "a".repeat(65), "org:other"]) expect(() => tenantKey(ctx, bad), bad).toThrow();
    expect(() => tenantKey({ orgId: "a:b" }, "settings")).toThrow();
  });

  it("tenantObjectName is per company AND user", async () => {
    const { tenantObjectName } = await import("../src/tenant");
    expect(tenantObjectName(ctx)).toBe("org:org_A1:user:user-9");
    expect(() => tenantObjectName({ orgId: "org_A1", userId: "x:y" })).toThrow();
  });

  it("envelopeOf carries exactly orgId, userId and requestId, and nothing else", async () => {
    const { envelopeOf, tenantEnvelopeSchema } = await import("../src/tenant");
    expect(envelopeOf(ctx)).toEqual({ orgId: "org_A1", userId: "user-9", requestId: "req-1" });
    expect(tenantEnvelopeSchema.safeParse({ orgId: "a:b", userId: "u", requestId: "r" }).success).toBe(false);
  });

  it("resolveTenant adds the tier, and returns null for a non-member before looking up the tier", async () => {
    const { resolveTenant } = await import("../src/tenant");
    let lookups = 0;
    const directory = {
      placementOf: async () => {
        lookups++;
        return { tier: "dedicated" as const, databaseBinding: "HYPERDRIVE_TENANT_ENTERPRISE" };
      },
    };
    const members = store({ "org_A1/user-9": "admin" });
    expect(await resolveTenant(members, directory, { sub: "user-9", org_id: "org_A1" }, "r1")).toEqual({
      orgId: "org_A1",
      userId: "user-9",
      role: "admin",
      tier: "dedicated",
      databaseBinding: "HYPERDRIVE_TENANT_ENTERPRISE",
      requestId: "r1",
    });
    expect(await resolveTenant(members, directory, { sub: "user-9", org_id: "org_B" })).toBeNull();
    expect(lookups).toBe(1);
  });

  it("tenantContextSchema refuses a tier and binding that disagree", async () => {
    const { tenantContextSchema } = await import("../src/tenant");
    expect(tenantContextSchema.safeParse({ ...ctx }).success).toBe(true);
    expect(tenantContextSchema.safeParse({ ...ctx, tier: "dedicated" }).success).toBe(false);
    expect(tenantContextSchema.safeParse({ ...ctx, databaseBinding: "HYPERDRIVE" }).success).toBe(false);
  });
});
