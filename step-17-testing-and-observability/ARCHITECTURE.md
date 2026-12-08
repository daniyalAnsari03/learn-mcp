# Architecture: the Stockroom sales server (step 17)

Coding agents now write most of the changes to this server, and nobody reads every line. So the server's **shape** is governed by a few boundaries, written here and checked on every push by `scripts/check-architecture.sh` (book lesson 15.10, Architecture is the control). A change that crosses a boundary fails CI, even if every test passes.

**How these rules change.** This file and the check are Daniyal's. An agent may *propose* a change to a rule, but a rule and the code it governs never change in the same commit: first the rule change on its own (reviewed for why), then the code.

## The layers

```
client (Claude, ChatGPT)
  -> src/index.ts            Worker entry: fetch / queue / Workflow / Durable Object exports
  -> src/mcp-route.ts        verifies the token, re-reads membership, builds the TENANT CONTEXT
  -> src/handler.ts          createMcpHandler, wires Cloudflare bindings into the server (the edge)
  -> src/server.ts           registers tools, resources, skills; every call goes through
  -> src/tool-guard.ts       rate limit, identity arguments refused, data-not-instructions, audit, log
  -> business modules        sales.ts, orders.ts, drafts.ts, imports.ts, reports.ts, events.ts, search.ts ...
                             plain TypeScript: they get a Queryable or a small interface, never a binding
  -> src/db.ts forTenant()   the ONLY door to Neon: one transaction, set_config for the company, RLS
  -> Neon (via Hyperdrive), D1 (auth only), KV, Durable Objects, Queues, Workflows (bindings at the edge only)
```

Edge files (the only ones that touch Cloudflare bindings or `cloudflare:workers`): `db.ts`, `handler.ts`, `index.ts`, `event-queue.ts`, `import-queue.ts`, `report-workflow.ts`, `tenant-directory.ts`, `user-state-do.ts`, `observability.ts`, plus `auth.ts`, `ai.ts`, `embedding.ts` and `mcp-route.ts`, which receive `env` as a parameter from the Worker entry.

## The rules

Each rule: what it says, why, which files may do it, and whether the script checks it.

| # | Rule | Why | Allowed in | Checked by the script |
| --- | --- | --- | --- | --- |
| R1 | Only the tenant module imports the database driver (`pg`). Tools, resources, widgets and business modules never do. | A tool with its own connection skips `forTenant`, so it runs with no company set and no transaction | `src/db.ts` (and `scripts/`, `test/`, which never run in the Worker) | Yes |
| R2 | Only the tenant module opens a transaction (`BEGIN`, `COMMIT`, `ROLLBACK`) or sets the company (`set_config('app.tenant_id', ...)`). | One place decides the company for a transaction, from the verified token, transaction-local, so it can never leak to the next request on a pooled connection | `src/db.ts`. **Exception:** `src/seed.ts`, the owner-only demo-data copy that `npm run seed` and the tests use; no Worker file imports it (checked as R2b) | Yes |
| R3 | KV keys and Durable Object names are built only by the tenant helpers (`tenantKey`, `tenantObjectName`, `orgPrefix`), always starting `org:<orgId>:`. No other file writes an `org:` key by hand, passes a literal key to KV, or names a Durable Object from anything else. | A hand-built key can drop or misplace the company, and then two companies share a cache entry or an object | `src/tenant.ts` builds them; any file may call the helpers | Yes |
| R4 | Secrets are read from `env` only at the edge: `BETTER_AUTH_SECRET` in `src/auth.ts` (and passed as a parameter to `company-admin.ts`), `CONFIRM_STATE_KEY` in `src/handler.ts`, which hands it to the server. | Secrets stay in two places that are easy to review; business code gets a value, never `env` | `src/auth.ts`, `src/handler.ts` | Yes |
| R5 | Only the edge files import `cloudflare:workers` (bindings, `env`, `DurableObject`, `WorkflowEntrypoint`, `tracing`). | Business logic stays plain TypeScript that can be tested and reused without Cloudflare | The edge files listed above | Yes |
| R6 | No tool input schema has a company field (`orgId`, `org_id`, `company_id`, `tenant_id` ...). Only the tenant context and the tenant envelope (both in `src/tenant.ts`) carry the company. | The company comes from the verified token only, never from the model | `src/tenant.ts` | Yes, for company fields. User-id fields are checked by the tests (`isolation.test.ts`, "no tool declares a company or user input"), because output schemas rightly contain `userId` |
| R7 | Folders import only downward: `src/` never imports from `test/` or `scripts/`; `widgets/` (browser code) never imports from `src/`. | The Worker must not bundle test or Node-only code; widgets run in the host's iframe and get data only through the MCP Apps bridge | — | Yes |
| R8 | Logs about tool calls and database work are structured JSON written by `src/observability.ts` (`logEvent`), which keeps an allow-list of fields and never logs arguments, results, names, emails, SQL or error messages. | Logs are searchable, and a log line cannot leak personal data or one company's rows | `src/observability.ts` | Partly: the script checks that `tool-guard.ts` and `db.ts` log through `logEvent`. Other `console.*` lines (older steps, ids and codes only) are reviewed by hand |

## What the script cannot catch

It searches text, so it cannot see: a forbidden import hidden behind a re-export or a dynamic `import()` with a computed name; SQL text built in a variable and run somewhere other than `db.ts`; a key built from the right helper but with the wrong company; a log line that puts personal data in an allowed field. Those are what the tests (`test/tenancy/cross-tenant.test.ts`, `rls.test.ts`, `observability.test.ts`) and review are for.
