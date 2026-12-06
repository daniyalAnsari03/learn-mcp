# Step 07 – Multi-tenant server (shared + dedicated)

**Live /mcp URL:** https://learn-mcp-step-07.daniyal-fde.workers.dev/mcp

Done when: two companies on different tiers (one shared, one dedicated) each see only their own data in Claude and ChatGPT, and a request for the other company's order is refused.

## What I built
- TENANCY.md: shared tables vs schema per company vs database per company compared. My choice: shared tables + forced RLS for most companies, and a separate Neon database (`enterprise`) for the enterprise tier.
- Tenant context, once per request: `{ orgId, userId, role, tier }`. Company and user come only from the verified token. Membership and role are read again from D1 on every call, so a removed member or demoted admin loses access on the next call.
- Tenant router: shared company → Hyperdrive `HYPERDRIVE` (database neondb). Enterprise company → its own Hyperdrive `HYPERDRIVE_TENANT_ENTERPRISE` (database enterprise). The `tenants` table says which company uses which. Tools don't know the tier.
- The tier lookup itself always reads the shared database (cached 60 s in KV under `org:<orgId>:tenant`).
- `npm run migrate:all` runs the same 8 migrations on both databases. `npm run set-tier` moves a company to a tier.
- Helpers for later steps: `tenantKey()` (KV keys start with `org:<orgId>:`), `tenantObjectName()`, `TenantEnvelope`.
- New tools: get_order, list_my_companies, get_company_settings, update_company_settings (admin only, KV cache cleared on update), invite_member, remove_member, list_company_members (admin only). No tool takes a company or user ID as input.
- Both Hyperdrive configs connect as stockroom_worker (no BYPASSRLS) with caching off.

## Tested
- npm test: 11 files, 119/119 pass (cross-tenant suite in test/tenancy/ with one shared and one dedicated company). Typecheck passes.
- Deployed with two real companies: Daniyal's company (shared) and heer's company (dedicated, enterprise database). Each got the 123 demo orders in its own database.
- Both companies have the same demo order IDs, so to prove a refusal I added a marker order SO-9999 only in Daniyal's company.
  - Claude: Daniyal sees SO-9999; heer gets "not found" and sees only her own orders (claude.png).
  - ChatGPT: same result (chatgpt.png).
- As admin in Claude I changed Daniyal's company currency to USD; it saved (claude-daniyal-settings-usd.png).
- Checked in Neon: stockroom_worker has no BYPASSRLS on both databases, and RLS is forced on orders, company_settings and tenants.

## Changes from the README / my decisions
- The enterprise database is on the same Neon branch, so it shares compute (no noisy-neighbour protection). A separate Neon project would fix that.
- Added get_order (not in the README list) so a guessed order ID can be tested, and list_company_members so an admin can see who to remove.
- The dedicated database is a second database on the step-07 branch, not a separate project (free plan, cost).
- This server has no resources or prompts since step 5, so the suite checks they stay empty.

## Reflection
- Learned: one server can send each company to a different database (shared or its own) with a tenant router, and the tools never need to know which one.
- Hard: setting up the second Hyperdrive and the connection strings without showing secrets, and proving a refusal when both companies had the same demo order IDs. I solved it with a clipboard helper and a marker order SO-9999 in only one company.
- Next: per-company SSO (prompt 6) with Better Auth, and then search by meaning in step 08.
