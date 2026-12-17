// The edge that answers "which tier is this company on?". It reads the
// tenants table in the SHARED database (always through the shared
// HYPERDRIVE, with the company set for the transaction, so RLS lets it see
// only that company's own row) and caches the answer in Workers KV for 60
// seconds under org:<orgId>:tenant.
//
// Why a cache: without it, every tool call would open one extra connection
// just to learn the tier. Why only 60 seconds (KV's shortest TTL): moving a
// company between tiers is rare, and a minute of staleness only means the
// old database answers for a minute; it never sends a company to ANOTHER
// company's database, because the key itself carries the company.

import { env } from "cloudflare:workers";
import { z } from "zod";
import { forTenant } from "./db";
import { DEDICATED_BINDING, tenantKey, type TenantDirectory, type Tier } from "./tenant";

const placement = z
  .object({ tier: z.enum(["shared", "dedicated"]), databaseBinding: z.string().regex(DEDICATED_BINDING).nullable() })
  .refine((p) => (p.tier === "dedicated") === (p.databaseBinding !== null));

export const CACHE_TTL_SECONDS = 60;

export function neonTenantDirectory(): TenantDirectory {
  return {
    async placementOf(orgId) {
      const key = tenantKey({ orgId }, "tenant");
      // A cached value is checked like any input: a bad one is ignored.
      const cached = placement.safeParse(await env.TENANT_CACHE.get(key, "json").catch(() => null));
      if (cached.success) return cached.data;
      const row = await forTenant(
        { orgId, tier: "shared", databaseBinding: null },
        async (db) =>
          (await db.query("SELECT tier, database_binding FROM tenants WHERE org_id = $1", [orgId])).rows[0] as
            | { tier: Tier; database_binding: string | null }
            | undefined,
        { readOnly: true },
      );
      const value = placement.parse(row ? { tier: row.tier, databaseBinding: row.database_binding } : { tier: "shared", databaseBinding: null });
      await env.TENANT_CACHE.put(key, JSON.stringify(value), { expirationTtl: CACHE_TTL_SECONDS });
      return value;
    },
  };
}
