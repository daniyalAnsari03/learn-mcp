# TENANCY.md: how this server keeps companies apart

Decision record for Step 07 (Stockroom sales server). Status: accepted.

## The question

Stockroom is signing many small distributors on a shared plan and one large
retailer that wants its own database. One deployment must serve them all, and
one company must never see another's data.

## Three isolation models

| | **Shared schema + RLS** (pool) | **Schema per tenant** (bridge) | **Database / Neon project per tenant** (silo) |
| --- | --- | --- | --- |
| Isolation | Rows apart. Every row has `org_id`; forced row-level security filters every query. One bug in a policy affects everyone. | Tables apart inside one database. A wrong `search_path` reaches another company's schema. | Strongest: a separate database (or project). A query cannot reach another company's data at all. |
| Cost | Lowest: one database, one Hyperdrive config, one Neon branch per step. | Low money, but thousands of schemas slow the catalog and backups. | Highest: one database and one Hyperdrive config per company; a Neon project per company also has its own compute. |
| Migrations | Run once. | Run once per schema, and they can drift apart. | Run once per database. Needs a runner that loops over every tenant database (`npm run migrate:all`). |
| Noisy neighbours | One heavy company slows everyone; needs per-company limits. | Same database, same compute: same problem. | Gone: a dedicated company has its own compute (if it has its own Neon project or endpoint). |
| Backups / restore | One backup for all; restoring one company means copying rows out by `org_id`. | Per schema dump is possible. | Per company: restore or delete one company's database alone. |
| Compliance (data residency, "our data alone") | Hard to promise "your data is in its own place". | Partly. | Easy: own database, can even be in its own region. |

## Decision

- **Shared tier (default, most companies):** shared tables in the step-07 Neon
  branch, `org_id` on every row, FORCED row-level security, the company set per
  transaction with `set_config('app.tenant_id', $1, true)` (step 6).
- **Dedicated tier ("enterprise"):** the company gets its own Neon database,
  reached through its OWN Hyperdrive config (binding `HYPERDRIVE_TENANT_<NAME>`),
  with exactly the same numbered migrations. Row-level security and
  `set_config` still apply inside it, so the code path is identical: defence
  in depth even when the company is alone in its database.
- A company's tier lives in the `tenants` table of the shared database
  (`org_id`, `tier`, `database_binding`). No row means "shared".
  Only the owner sets it (`npm run set-tier`); the server can only read it.
- Tools never know the tier: they call `forTenant(ctx, fn)`, and the router
  inside it picks the connection.

## Where the tenant context comes from

`src/tenant.ts` and `src/mcp-route.ts`, once per request:

1. Better Auth verifies the access token (signature, issuer, audience, expiry, `mcp:tools` scope).
2. `orgId` = the token's `org_id` claim (chosen by the user when they connected), `userId` = `sub`.
3. Membership and **current** role are read from D1 on every request. Not a member any more → 403. So removal or demotion works on the next call, not when the token expires.
4. Tier and database binding are read from `tenants` (cached in KV for 60 s under `org:<orgId>:tenant`).
5. A fresh `requestId` is made. The result `{ orgId, userId, role, tier, databaseBinding, requestId }` is passed to every handler.

No tool, resource or prompt takes a company or user id as input (tested). A
token speaks for one company for its whole life: to work in another company,
the user disconnects and connects again, choosing the other company.

## Every place the server touches company data

| Place | How it gets the tenant |
| --- | --- |
| Tools reading sales (`describe_schema`, `answer_business_question`, `compare_designs`, `list_orders`, `get_order`, `get_sales_summary`) | `forTenant(ctx, …)` → router → right Hyperdrive → `set_config` + `org_id = $1` |
| `create_order` | same, read-write transaction |
| `get_company_settings`, `update_company_settings` | KV `tenantKey(ctx, "settings")` = `org:<orgId>:settings`, then Neon `company_settings` via `forTenant` |
| `list_my_companies` | D1, filtered by `userId` from the token |
| `list_company_members`, `invite_member`, `remove_member` | D1, filtered by `organizationId = ctx.orgId`, admin role checked from the current membership |
| `/accept-invitation` page | Better Auth checks the signed-in session's email against the invitation |
| Resources and prompts | None in this server (since step 5); the suite checks that none appear |
| Logs | `logPrefix(ctx)` = `org:<orgId>:req:<requestId>:`, plus error codes only, never rows |
| Later steps (Durable Objects, queues, Workflows, tasks, events) | `tenantObjectName(ctx)` and `TenantEnvelope { orgId, userId, requestId }` are ready in `src/tenant.ts` |

## Invitations: a limit, written down on purpose

The server sends no email. So an invitation is only accepted by a signed-in
user whose email **matches the invitation and is verified**
(`requireEmailVerificationOnInvitation: true` in Better Auth). Email-and-password
sign-up here never verifies an email, so in practice today an admin shares the
accept link and the person can only accept once their email is verified some
other way (for example an SSO provider in a later step, or the owner marking it
verified in D1 after checking it by hand). This is safer than accepting any
signed-in user who has the link: a leaked link alone does not let a stranger in.

## Single sign-on (optional prompt 6)

Not built in this step (optional). Plan: Better Auth `@better-auth/sso` with the
provider's `organizationId` set, so staff signing in through that company's
OIDC provider become `member` of that one company only.

## Test results

`npm test` on 2026-12-06 (local, Workers runtime, real Neon test databases:
one shared, one dedicated, both built by the same migrations): **11 files,
119 tests, all passing** (the migrations test first failed because it still
expected 6 migrations; fixed and re-run).

`test/tenancy/cross-tenant.test.ts`, acting as one company against another:

| Attempt | Result |
| --- | --- |
| Shared company A's writes land in the shared DB, dedicated company C's in its own DB, never the other | refused / passes |
| A sees its own marker rows, never C's (and C never A's) | passes |
| Dedicated company with a missing or wrong binding | error, never the shared DB |
| Server tries to change a company's tier | refused (no UPDATE right on `tenants`) |
| A guesses C's order id | same "not found" as a made-up id |
| resources/list, templates, prompts, resources/read with C's id | empty, nothing of C's |
| A changes settings | only `org:<A>:settings` and A's row change; C keeps defaults |
| A KV key part containing `:org:<C>` | refused |
| Query with its WHERE removed, on the shared AND the dedicated DB | RLS returns only the caller's company |
| Token naming a company the user is not in | 403 |
| User in two companies | each token sees only its own company |
| Member calls admin tools | 403-style error |
| Removed member, same token | 403 on the next call |
| Remove another company's member | same answer as an unknown email |
| Demoted admin | admin tool refused on the next call |
| Invitation: stranger with the link, invitee with unverified email | refused; accepted only once the email is verified |

### Deployed check (2026-12-06)

Deployed as `learn-mcp-step-07` with two Hyperdrive configs (both as
`stockroom_worker`, query caching disabled): `neondb` (shared) and
`enterprise` (dedicated). Two real companies, each signed in separately:

| Check | Result |
| --- | --- |
| Shared company lists its orders (Claude) | 123 orders, its own |
| Dedicated company lists its orders (Claude, ChatGPT) | 123 orders, all from the `enterprise` database (it has 0 rows in the shared one) |
| Marker order `SO-9999`, only in the shared company | shared company sees it (Claude, ChatGPT); dedicated company gets "not found" (Claude, ChatGPT) |
| Admin changes currency to USD | saved, new value returned (Claude) |
| `stockroom_worker` on both databases | no BYPASSRLS, not superuser; RLS forced on `orders`, `company_settings`, `tenants` |

Screenshots: `claude.png`, `chatgpt.png` (and the single shots beside them).
