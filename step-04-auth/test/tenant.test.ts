import { describe, expect, it } from "vitest";
import { baseUrl, mcpResource } from "../src/auth";
import { principalSchema, assertSafeId, noteKey, pickCompany, resolvePrincipal, userNotePrefix, type MembershipStore } from "../src/tenant";

const store = (roles: Record<string, string>): MembershipStore => ({
  getRole: async (orgId, userId) => roles[`${orgId}/${userId}`] ?? null,
  listMembers: async () => [],
});

describe("tenant keys", () => {
  it("builds org:<orgId>:user:<userId>:note:<id>", () => {
    expect(noteKey({ orgId: "o1", userId: "u1" }, "n1")).toBe("org:o1:user:u1:note:n1");
    expect(userNotePrefix({ orgId: "o1", userId: "u1" })).toBe("org:o1:user:u1:note:");
  });

  it("refuses ids that could break out of their slot in a key", () => {
    for (const bad of ["a:b", "a/b", "", "x".repeat(200), "a b", "../x"]) {
      expect(() => assertSafeId("id", bad)).toThrow();
      expect(() => noteKey({ orgId: bad, userId: "u" }, "n")).toThrow();
      expect(() => noteKey({ orgId: "o", userId: bad }, "n")).toThrow();
    }
  });

  it("one user's prefix is never inside another user's prefix", () => {
    // "u1" must not match "u10": the prefix ends with ":note:" after the id.
    expect(noteKey({ orgId: "o", userId: "u10" }, "n").startsWith(userNotePrefix({ orgId: "o", userId: "u1" }))).toBe(false);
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
