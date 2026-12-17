# Bootcamp progress

Deadline: form editable until 17 Jan 2027 (extended). One submission form.

## Current step

Step 21 (capstone) next, in a new thread. Steps 00 to 20 tagged (step 20 tag after its commit) and the form shows step 20 once updated (17 Dec 2026). Steps 12 to 16 are on the second Cloudflare account (daniyal-fde2); steps 17 to 20 on the third (daniyal-fde3).

## Steps

| Step | Status | Live /mcp URL | Tag |
| --- | --- | --- | --- |
| 00 Readiness check | Done (not graded) | n/a | `step-00-done` |
| 01 Hello World | Built, tested (6 tests), live in Claude and ChatGPT | https://learn-mcp-step-01.daniyal-fde.workers.dev/mcp | `step-01-done` |
| 02 Tool Design | 4 notes tools on Workers KV, tested (11 tests), live in Claude and ChatGPT | https://learn-mcp-step-02.daniyal-fde.workers.dev/mcp | `step-02-done` |
| 03 Resources and Prompts | Notes as note://{id} resources and a summarize_notes prompt, tested (19 tests); prompt works in Claude, resources shown in MCP Inspector | https://learn-mcp-step-03.daniyal-fde.workers.dev/mcp | `step-03-done` |
| 04 Auth | Better Auth + D1, companies and roles, tested (59 tests), live in Claude and ChatGPT. Defence video still to do | https://learn-mcp-step-04.daniyal-fde.workers.dev/mcp | `step-04-done-v2` |
| 05 Relational Databases | Neon Postgres, 1NF to 3NF, 3 read-only tools, 65 tests on Neon, live in Claude and ChatGPT | https://learn-mcp-step-05.daniyal-fde.workers.dev/mcp | `step-05-done` |
| 06 Neon Production | Hyperdrive (caching off), stockroom_worker without BYPASSRLS, forced row-level security with forTenant, list_orders / get_sales_summary / create_order, 97 tests; live in Claude and ChatGPT (two companies kept apart) | https://learn-mcp-step-06.daniyal-fde.workers.dev/mcp | `step-06-done` |
| 07 Multi-Tenancy | Tenant context per request, tenant router (shared neondb + dedicated enterprise database, one Hyperdrive each, caching off), company settings in KV and Neon, member tools, 119 tests incl. cross-tenant suite; live in Claude and ChatGPT (shared and dedicated company kept apart, marker order SO-9999 refused to the other company) | https://learn-mcp-step-07.daniyal-fde.workers.dev/mcp | `step-07-done` |
| 08 Semantic Search (pgvector) | Policies and products searched by meaning (bge-m3 on Workers AI, pgvector on Neon, forced RLS), cites document and line or abstains; add_policy_document admin-only; 12-question eval 10/10 + 2/2, threshold 0.55; 135 tests; live in Claude and ChatGPT (two companies, shared and dedicated, each got its own discount limit). Defence video still to do | https://learn-mcp-step-08.daniyal-fde.workers.dev/mcp | `step-08-done` |
| 09 Generative UI (MCP Apps) | React widgets as ui:// pages: orders table (Next page), sales chart, order form that calls create_order itself; standard ext-apps APIs only; 143 tests; live in Claude and ChatGPT (shared and dedicated company, each form order saved only in its own database) | https://learn-mcp-step-09.daniyal-fde.workers.dev/mcp | `step-09-done` |
| 10 Skills over MCP | Shared monthly-sales-review skill + per-company company-playbook skill (SDK SkillsExtension, cacheScope private, digest changes on edit), admin-only update_company_playbook, playbook text kept as quoted data; 157 tests; Claude: playbook + review vs target + admin update work; ChatGPT: read + update work with a second account; skill itself not seen loading in either client (tool fallback used). Defence video still to do | https://learn-mcp-step-10.daniyal-fde.workers.dev/mcp | `step-10-done` |
| 11 Durable Objects | UserState Durable Object per user (org:<orgId>:user:<userId>), draft order tools (add/view/clear/submit_draft, idempotent submit), 20 writes per user per minute on every write tool, 24 h alarm clears stale drafts; 174 tests; live in Claude and ChatGPT (two companies, each its own draft; rate limit refused calls 21-25 in ChatGPT) | https://learn-mcp-step-11.daniyal-fde.workers.dev/mcp | `step-11-done` |
| 12 Queues | bulk_import_orders (admin only, CSV up to 1000 rows, batches of 50 on learn-mcp-step-12-order-imports with the tenant envelope) + get_import_status; idempotent consumer (import ID + line number, same transaction), membership and admin re-checked before every batch, DLQ consumer finishes the import; 192 tests; new Cloudflare account + new Neon project; live in Claude and ChatGPT (two companies, each import only in its own company) | https://learn-mcp-step-12.daniyal-fde2.workers.dev/mcp | `step-12-done` |
| 13 Cloudflare Workflows | Sales report as a Workflow (SalesReportWorkflow): start_sales_report / get_report_status / approve_report (admin only); steps with retries, waitForEvent for approval (7 days), membership and admin re-checked before publish; 204 tests; tested in Claude (report published after approval) and ChatGPT (own report awaiting approval; Claude company's report "not found"). | https://learn-mcp-step-13.daniyal-fde2.workers.dev/mcp | `step-13-done` |
| 14 Tasks | MCP Tasks extension by hand (SDK 2.4.0 has none): generate_sales_report returns a task for a Tasks client; tasks/get, tasks/update (confirm a 2-3 year report, input_required), tasks/cancel (terminates the run); fallback tools + TaskStatus widget; 214 tests; tested in Claude (free account, no Tasks: fallback + widget; model skipped confirmation once, noted for step 16) and ChatGPT (own report; Claude company's report "not found"). | https://learn-mcp-step-14.daniyal-fde2.workers.dev/mcp | `step-14-done` |
| 15 Events | Events extension by hand: outbox table written in the order's transaction, drain messages on learn-mcp-step-15-events, poll + checked and signed webhooks (push refused), subscriptions + dedupe ledger in each user's UserState, list_recent_events fallback; 228 tests (events 14); tested in Claude (2 orders + threshold event via list_recent_events) and ChatGPT (empty feed, then only its own order). Defence video still to do | https://learn-mcp-step-15.daniyal-fde2.workers.dev/mcp | `step-15-done` |
| 16 Security hardening | Threat model and hardening; elicitation confirmations | https://learn-mcp-step-16.daniyal-fde2.workers.dev/mcp | `step-16-done` |
| 17 Testing and observability | CI, evals, traces; manual evals 30/30 in both clients | https://learn-mcp-step-17.daniyal-fde3.workers.dev/mcp | `step-17-done-v2` |
| 18 Deploy and test | Staging + production, CI green | https://learn-mcp-step-18.daniyal-fde3.workers.dev/mcp | `step-18-done` |
| 19 Generative UI dashboard | show_sales_dashboard; Claude 20/20 (company A), ChatGPT 20/20 (company B), every eval checked in Worker logs; isolation both ways | https://learn-mcp-step-19.daniyal-fde3.workers.dev/mcp | `step-19-done` |
| 20 Billing and distribution | Stripe test mode: Free 300 / Pro 3,000 / Team 15,000 units, CompanyUsage Durable Object per company, webhook finds the company from the saved checkout record (not metadata), get_my_plan + upgrade_plan; billing tests 19/19, full suite 324/325 (1 Neon drop, passed on rerun); Claude (company A) and ChatGPT (company B): limit reached, test card, Pro; checked in Worker logs | https://learn-mcp-step-20.daniyal-fde3.workers.dev/mcp | `step-20-done` |

## Decisions

- Cloudflare workers.dev subdomain: `daniyal-fde`.
- MCP SDK v2 is `@modelcontextprotocol/server`, pinned to the version `agents` lists as its peer dependency.
- Tests use `@cloudflare/vitest-plugin` (the old `@cloudflare/vitest-pool-workers` is deprecated).
- ChatGPT custom MCP server is available on my account; use **No authentication** until step 4.
- Step 02: notes live in Workers KV (binding `NOTES`); the notes logic is plain TypeScript in `src/notes.ts`.
- Test prompts are written in Roman Urdu and never name a tool.
- Step 03: own KV namespace `learn-mcp-step-03-notes`; list-changed notification sent with `handler.notify`.
- Step 03: claude.ai shows MCP prompts but not resources; ChatGPT shows neither (tools only); MCP Inspector shows both.
- Step 05: one Neon project for steps 05 to 12 (region Singapore), branches step-05 (deployed) and step-05-dev (tests and experiments). Tests create their own temporary database inside step-05-dev.
- Step 05: tools use fixed SQL, run in a READ ONLY transaction, and filter by org_id from the token. Row-level security comes in step 6.
- Step 06: Neon branches step-06 (deployed, through Hyperdrive learn-mcp-step-06-db) and step-06-dev. The Worker logs in as stockroom_worker (no BYPASSRLS); neondb_owner only runs migrations and seeds. Tests still use a temporary database on step-05-dev.
- Step 06: ChatGPT tested with a second account (Hira's company) to show isolation.
- Step 07: Neon branches step-07 (databases neondb = shared tier, enterprise = dedicated tier) and step-07-dev. Hyperdrive learn-mcp-step-07-shared and learn-mcp-step-07-enterprise (both stockroom_worker, caching off), KV learn-mcp-step-07-cache, D1 learn-mcp-step-07-auth.
- Step 07: shared tables + forced RLS by default; a dedicated database for the enterprise tier, chosen through the tenants table; the tier lookup always reads the shared database (cached 60 s in KV). Company only from the token; membership and role re-checked in D1 every request.
- Step 07: SSO (optional prompt 6) not built. Invitations accepted only by a signed-in user with the same verified email.
- Step 08: Neon branch step-08 (databases neondb and enterprise), Hyperdrive learn-mcp-step-08-shared and -enterprise (caching off), D1 learn-mcp-step-08-auth, KV learn-mcp-step-08-cache. No step-08-dev branch: tests make and drop temporary databases.
- Step 08: policy threshold 0.55 (real answers 0.64 to 0.79, off-topic at most 0.44). Hybrid search not added: product codes ranked first by meaning 3/3. Workers AI token WORKERS_AI_API_TOKEN lives only in .dev.vars (30 days).
- Step 08: CI file .github/workflows/step-08-retrieval.yml runs the eval with the test embedder (no database, no secrets).
- Step 08: ChatGPT review fix: one document write per company at a time (advisory lock) plus a test.
- Step 09: Neon branch step-09 (neondb + enterprise), Hyperdrive learn-mcp-step-09-shared and -enterprise (caching off), D1 learn-mcp-step-09-auth, KV learn-mcp-step-09-cache.
- Step 09: widgets bundled with esbuild into dist/widgets.json (git-ignored, built before dev/test/deploy); new read-only tool show_order_form; widget pages hold no data.
- Step 10: Neon branch step-10 (neondb + enterprise), Hyperdrive learn-mcp-step-10-shared and -enterprise (caching off), D1 learn-mcp-step-10-auth, KV learn-mcp-step-10-cache. Migration 0011 company_playbook. Admin text is stored as data and shown only inside a quoted JSON block.
- Step 10: Neon free plan is now at 10 of 10 branches; delete old step branches only after their grade is in.
- Step 11: no new Neon branch (10 of 10). New databases on the step-10 branch: step11 (shared), step11_enterprise (dedicated, ready), step11dev. Do not delete branch step-10 until step 11 is graded.
- Step 11: Hyperdrive learn-mcp-step-11-shared (caching off). The account is at 10 of 10 Hyperdrive configs, so the dedicated binding temporarily uses learn-mcp-step-10-enterprise. D1 learn-mcp-step-11-auth, KV learn-mcp-step-11-cache.
- Step 11: submit_draft is idempotent with an order id reserved per draft (no migration); the rate limit is a sliding 60 s window in the Durable Object, refused calls not counted, fail closed.
- Step 12: a SECOND free Cloudflare account (workers.dev subdomain daniyal-fde2) and a SECOND Neon project learn-mcp-step-12 (Singapore, Free plan), branches step-12 (deployed) and step-12-dev (dev + tests). Steps 01-11 stay on the first account and project. Reason: first account at 10/10 Hyperdrive, first project at 10/10 branches, and nothing is deleted before grading.
- Step 12: on the new account: D1 learn-mcp-step-12-auth, KV learn-mcp-step-12-cache, queues learn-mcp-step-12-order-imports and -dlq, Hyperdrive learn-mcp-step-12-shared (neondb) and learn-mcp-step-12-enterprise (database enterprise on step-12), both caching disabled (Wrangler created them with caching on; I turned it off and checked).
- Step 12: bulk import is admin-only; imported orders use today's catalog price; one CSV row = one order with one product. Queue: batch 10, timeout 5 s, 3 retries, 30 s delay, DLQ, max concurrency 2.
- Step 12 on: wrangler is logged in to the NEW account. To touch steps 01-11 again, log out and log in with the first account.
- Steps 13 to 15: Neon branches step-13/-dev, step-14/-dev, step-15/-dev in project learn-mcp-step-12 (9 of 10 branches used). Hyperdrive on the second account: 8 of 10 (two per step, caching disabled and checked). compatibility_date 2026-12-06 because the pinned Wrangler runtime refuses 2026-12-07.
- Step 13: a task id = report id = Workflow instance id; ownership checked in Neon before Cloudflare is asked about a run.
- Step 14: the client declares Tasks per request in _meta; the SDK passes it as ctx.mcpReq.envelope. Unknown or other company's task = "Task not found" (-32602).
- Step 15: subscriptions per user (UserState), not one object per company; threshold "once a month" kept as a UNIQUE key in Neon; no cron sweeper (it would keep Neon awake): a failed queue send waits for the company's next drain, and poll reads the outbox directly.
- Step 20: Neon branch step-20, Stripe sandbox (country United States, test mode only, server refuses non-sk_test_ keys). ChatGPT directory setting kept only as a plan in DISTRIBUTION.md (code removed on my request). upgrade_plan costs 0 units so a company at its limit can still upgrade. Stripe secrets set by me with cf workers secrets update.
- Step 19: an eval counts only if the Worker logs show exactly one expected tool call; Claude prompts start with "Using step-19," and tools are set to Always allow.

## Open issues

- Steps 01, 02 and 03: done (form updated 2026-12-04).
- Steps 01 to 03 have no login yet: keep no real customer data in them.
- `npm audit` shows high advisories inside wrangler/miniflare (local dev tools only). Recheck when wrangler updates.
- Step 04: defence video link (tag step-04-done-v2 done).
- Step 10: defence video (milestone) and its link in NOTES.md, screenshots committed. Second-AI review done (ChatGPT, 2 fixes, sign-off enforcement refused).
- Step 10: ChatGPT connector on the HEer account still did not call the tools (reason not proven); it worked on another account.
- Form: updated to last step 19 and https://learn-mcp-step-19.daniyal-fde3.workers.dev/mcp (2026-12-17). Add the defence video links when they exist.
- Step 08: defence video (milestone, pass/fail), link in NOTES.md.
- Step 07: step-07-dev branch not migrated yet (only needed for npm run dev: npm run migrate, npm run create-worker-role).
- Step 07: enterprise database shares the step-07 branch compute (no noisy-neighbour protection).
- Step 07 folder: NOTES-draft.md and PROGRESS-update.md are drafts, do not commit.
- Old decision "test prompts never name a tool": Step 06 test prompts did name tools. Decide which rule to keep.
- Step 06 folder still has NOTES-draft.md and duplicate screenshots (claude01/02, chatgpt01/02), not committed; delete them.
- Step 05: the connector still uses the neondb_owner role; step 6 adds a separate role.
- Step 12: reflection in my words, commit, tag step-12-done, form (last step 12, https://learn-mcp-step-12.daniyal-fde2.workers.dev/mcp).
- Step 12 leftovers on the FIRST account (made before the plan changed, unused): D1 learn-mcp-step-12-auth, KV learn-mcp-step-12-cache, queues learn-mcp-step-12-order-imports and -dlq, and database step12dev on the first Neon project's step-10 branch. Decide later; nothing deleted.
- Step 11: when a graded step's Hyperdrive config is deleted, create learn-mcp-step-11-enterprise for database step11_enterprise and swap the id in wrangler.jsonc.
- Steps 13, 14, 15: test in Claude and ChatGPT, screenshots, NOTES.md in my own words + reflection, commit, tags step-13-done, step-14-done, step-15-done, form (last step and its URL).
- Step 15 (milestone): defence video + link in NOTES.md, second-AI review (zip without .dev.vars, node_modules, .wrangler).
- Neon API key made for the night run: revoke it in the Neon Console (Account settings, API keys).
- Possible leftover temporary test databases on step-13-dev and step-15-dev from test runs that were stopped early. Harmless; check in the Neon Console.
- Hyperdrive at 8 of 10 on the second account: steps 16 and 17 fit, then delete graded steps' configs.
- Step 15 known limit: the poll cursor is a global number, so cursor gaps show that other companies wrote events (no data). Possible fix: encrypted cursor.
- Defence videos for milestones 04, 08, 10, 15, 18 (pass/fail), before 17 Jan.
- Step 20: ARCHITECTURE.md rule R4 should list STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET (separate commit).
- Step 20: Claude and ChatGPT showed the plain upgrade link, not a URL-elicitation popup.
- Before step 21: check free room on the third Cloudflare account (D1, Hyperdrive) and Neon branches; delete graded steps' resources only after their grade.
