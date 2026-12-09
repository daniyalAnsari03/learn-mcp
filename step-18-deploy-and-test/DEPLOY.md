# Production setup: the Stockroom sales server (step 18)

Stockroom is going live with paying customers, so the server now runs as three
separate environments, and a change reaches customers only after it has passed
the tests, a staging deploy and my approval.

## The three environments

| | dev | staging | production |
| --- | --- | --- | --- |
| Runs where | my laptop, `npm run dev` | Cloudflare, Worker `learn-mcp-step-18-staging` | Cloudflare, Worker `learn-mcp-step-18` |
| URL | `http://localhost:8787/mcp` | `https://learn-mcp-step-18-staging.daniyal-fde3.workers.dev/mcp` | `https://learn-mcp-step-18.daniyal-fde3.workers.dev/mcp` |
| Config | top level of `wrangler.jsonc` + `.dev.vars` | `env.staging` in `wrangler.jsonc` | top level of `wrangler.jsonc` |
| Sign-in (D1) | local D1 | `learn-mcp-step-18-staging-auth` | `learn-mcp-step-18-auth` |
| Neon branch (project `learn-mcp-step-17`) | `step-18`, database `step17dev` | `step-18-staging` | `step-18` |
| Hyperdrive (caching off, role `stockroom_worker`) | local connection | `learn-mcp-step-18-staging-shared`, `-staging-enterprise` | `learn-mcp-step-18-shared`, `-enterprise` |
| KV cache | local | `learn-mcp-step-18-staging-cache` | `learn-mcp-step-18-cache` |
| Queues (each with a dead-letter queue) | local | `learn-mcp-step-18-staging-order-imports`, `-staging-events` | `learn-mcp-step-18-order-imports`, `-events` |
| Workflow | local | `learn-mcp-step-18-staging-sales-report` | `learn-mcp-step-18-sales-report` |
| Durable Objects (`UserState`) | local | staging Worker's own | production Worker's own |
| Rate-limit namespace | local | `1019` | `1018` |
| Secrets | `.dev.vars` | `wrangler secret put ... --env staging` | `wrangler secret put ...` |
| Deployed by | nobody | CI, on every push to `main` | CI, only after I approve |

All three use the same code and the same Cloudflare account (`daniyal-fde3`).
**No application data or binding is shared between staging and production**:
not a sign-in database, a company, a user, a token, a cache entry, a queue
message, a Workflow run, a Durable Object or a database row. A company that
exists in staging does not exist in production. What IS shared is the
account itself: who can log in to the Cloudflare dashboard, the CI API token,
billing and the free-plan quotas. A client with stricter needs would get
separate Cloudflare accounts and separate Neon projects, not just separate
resources and branches (review point S3). Wrangler does not inherit bindings into
an environment, so `env.staging` lists every binding again on purpose.

### Why staging has its own Neon branch

Staging runs real migrations and real test companies before production does.
If it shared production's branch, a bad migration or a test import on staging
would change customers' data. A Neon branch is a cheap copy, so staging gets
`step-18-staging`. (It was made from `step-17`, not `step-18`; at that moment
`step-18` was an unchanged copy of `step-17`, so both branches started with the
same schema and data.)

## Custom domain

The step asks for production on a custom domain. A domain costs money and this
bootcamp uses no paid resources, so production stays on `workers.dev`, which
`SUBMITTING.md` accepts and which Claude and ChatGPT connect to the same way.
`wrangler.jsonc` keeps a commented `routes` example. Moving to a domain later
means: add the route, change `BETTER_AUTH_URL` to the new URL, redeploy, and
tell clients to reconnect, because tokens name the old URL as their audience
and stop working.

## Secrets

Each environment has its own values; staging never reuses a production secret,
so a leak from staging cannot sign tokens or seal confirmations for production.

| Secret | Where | How |
| --- | --- | --- |
| `BETTER_AUTH_SECRET` | production, staging (different values) | `npx wrangler secret put BETTER_AUTH_SECRET [--env staging]` |
| `CONFIRM_STATE_KEY` | production, staging (different values) | `npx wrangler secret put CONFIRM_STATE_KEY [--env staging]` |
| `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | GitHub Actions secrets | fork Settings > Secrets and variables > Actions |
| `ANTHROPIC_API_KEY`, `EVALS_ACCESS_TOKEN` (optional) | GitHub Actions secrets | only when there are Claude API credits |
| Neon owner connection strings, `WORKER_DB_PASSWORD` | `.dev.vars` on my machine only | never in CI, never in a Worker |

The Worker holds no connection string: it reaches Neon only through Hyperdrive.
No secret is in `wrangler.jsonc`, the workflow file or git.

The Cloudflare API token for CI should be a custom token for the `daniyal-fde3`
account only, with the least it needs to deploy: Workers Scripts Edit, Workers
KV Storage Edit, D1 Edit, Queues Edit, Hyperdrive Read, and Workflows Edit if
offered. If a deploy fails with a permission error, add only the permission it
names.

## How a change ships

1. Push to any branch: CI runs the architecture check and all tests, including
   the cross-tenant suite (`test/tenancy/`).
2. Push (or merge) to `main`: if the tests pass, CI applies the D1 migrations to
   staging, deploys staging and runs the smoke check against it.
3. Release gate (`npm run release:gate`): the eval pass rate must not drop below
   `evals/gate.json`. With Claude API credits it runs the step 17 eval script
   against staging; without them it grades the manual pass and says MANUAL.
4. Production waits in the GitHub `production` environment until I approve it
   in the Actions tab. Then CI applies the D1 migrations, deploys production
   and runs the smoke check.
5. After each release, I watch the logs and traces for 15 minutes (`RELEASE.md`).

Neon schema migrations are not run by CI, because they need the owner
connection string, which stays on my machine. Before a release that adds a
`db/migrations` file, I run `npm run migrate:all` (with `MIGRATE_ALL` listing
the production AND staging keys) so both branches have the new schema first.

## Commands

```powershell
npm run deploy:staging          # build + deploy learn-mcp-step-18-staging (CI does this)
npm run deploy:production       # build + deploy learn-mcp-step-18 (CI does this after approval)
npm run db:migrate:staging      # D1 sign-in migrations, staging
npm run db:migrate:production   # D1 sign-in migrations, production
npm run smoke -- https://learn-mcp-step-18-staging.daniyal-fde3.workers.dev
npm run release:gate
npm run setup-company -- <orgId> a|b shared|dedicated staging   # test data for a staging company
```

## Trade-off: lock-in

The tools, schemas, tenant module, SQL and tests are plain TypeScript and
Postgres and would move to another host. What ties this setup to Cloudflare:
Durable Objects, Queues, Workflows, Hyperdrive, D1, Workers AI, the rate-limit
binding and Wrangler environments. Moving would mean replacing those at the
edges, not rewriting the business logic.
