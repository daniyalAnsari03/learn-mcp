# Test plan: the Stockroom sales server (step 18)

What this server has, what checks it, and what each kind of check catches that the others miss. Run the tests with `npm test` (Vitest in the Workers runtime through `@cloudflare/vitest-plugin`, with real D1, KV, Durable Objects, Queues and Workflows bindings, and a throwaway Neon database per run).

## Three kinds of check

| Kind | How it runs | What it catches that the others don't |
| --- | --- | --- |
| **Unit tests** | One function, called directly in the Workers runtime | Edge cases of the rules themselves (CSV row checks, cursors, retry delays, sealed confirmations, log redaction, eval grading), cheaply and exactly |
| **Integration tests over MCP** | A real JSON-RPC request to `/mcp` with a real signed token, as two or more test users | Everything on the path a client takes: token check, membership re-read, scopes, the tool guard, Zod schemas, `forTenant`, row-level security, queues, Workflows, Durable Objects. A unit test that calls a handler directly skips all of this |
| **Evals** | Realistic prompts sent to a real model (`npm run evals`, or the manual pass in claude.ai and ChatGPT) | Whether the **model** picks the right tool, arguments and widget from our descriptions. Tests pass even when a reworded description makes the model choose the wrong tool |

Plus two checks that are neither: the **architecture check** (`scripts/check-architecture.sh`, boundaries in `ARCHITECTURE.md`) catches code in the wrong place, and **logs and traces** (`OBSERVABILITY.md`) catch what nobody predicted, in production.

## What is tested where

| Part of the server | Unit | Integration over MCP | Eval prompts |
| --- | --- | --- | --- |
| Sales questions, schema, design comparison (`answer_business_question`, `describe_schema`, `compare_designs`) | `sales.test.ts` | `sales.test.ts`, `isolation.test.ts` | E06 to E11 |
| Orders (`list_orders`, `get_order`, `create_order`, `get_sales_summary`) | cursors in `orders.test.ts` | `orders.test.ts`, `integration-two-users.test.ts` | E01 to E05 |
| Widgets (four `ui://` pages) | | `widgets.test.ts`, `pages.test.ts` | E01 to E04, E15, E25, E26 (manual pass shows them) |
| Policy search and products (pgvector) | | `search.test.ts`; retrieval question set `npm run eval:retrieval` | E12 to E14 |
| Skills over MCP (shared and per-company) | | `skills.test.ts` | E22 |
| Settings, playbook, members, invitations | | `isolation.test.ts`, `security.test.ts`, `integration-two-users.test.ts` | E20 to E24 |
| Durable Object: draft order, rate limits, confirmation nonces | `user-state.test.ts` | `user-state.test.ts`, `integration-two-users.test.ts` | E16 to E19 |
| Queue consumer: bulk imports, dead-letter queue | `imports.test.ts` (row checks, retry delay) | `imports.test.ts` (queue to Neon, removal and demotion mid-run) | E27, E28 |
| Workflow: sales reports, approval | | `reports.test.ts` | E25, E26 |
| Tasks extension | | `tasks.test.ts` | E25 |
| Events (outbox, poll, webhooks) | | `events.test.ts` | E29 |
| Auth: OAuth, tokens, scopes, CIMD | `cimd-fetch.test.ts` | `auth.test.ts`, `oauth-flow.test.ts`, `security.test.ts` | |
| Confirmations, tool guard, audit log | `security.test.ts` | `security.test.ts`, `integration-two-users.test.ts` | E30 |
| Tenant context and routing (shared and dedicated) | `tenant.test.ts` | `rls.test.ts` | |
| **Per-company isolation** | | `tenancy/cross-tenant.test.ts` (every tool against a marked row of another company), `rls.test.ts`, `isolation.test.ts`, `integration-two-users.test.ts` | |
| Migrations | | `migrations.test.ts` | |
| Structured logs (step 17) | `observability.test.ts` | `observability.test.ts` (one JSON line per real tool call) | |
| The eval file itself (step 17) | `evals.test.ts` (grading) | `evals.test.ts` (prompts match the real `tools/list` and schemas) | |
| Release gate (step 18) | `evals.test.ts` (pass-rate parsing, gate verdict, committed manual pass opens the committed gate) | | all 30 (the gate grades them) |
| Deployed environments (step 18) | | `npm run smoke -- <url>` after each deploy, in CI (401 without a token, OAuth metadata names the right `/mcp`) | `TEST-PLAN.md` by hand in both clients |

## What is not tested automatically

- What the model does with a tool's answer (how it words the reply): only the manual pass shows that.
- Widgets rendering inside the real hosts: tests check the HTML and its wiring, the manual pass checks the screen.
- Cloudflare's own behaviour in production (sampling of traces, Workers Logs retention, Hyperdrive pooling): checked by hand in the dashboard after deploying (`OBSERVABILITY.md`).
