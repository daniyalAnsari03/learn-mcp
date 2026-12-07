# Step 13 – Durable Jobs with Cloudflare Workflows

**Live /mcp URL:** https://learn-mcp-step-13.daniyal-fde2.workers.dev/mcp

Done when: a user can start a year-end sales report and get a report ID at once, get_report_status shows it move through its steps to "awaiting approval" with the year's totals, only a company admin can approve it, and the tests prove that another company's report ID is "not found", a forged run writes nothing, and an approver demoted between approval and publish gets the report refused instead of published.

## Accounts and resources (same second account and project as step 12)
- Cloudflare: the second account (`daniyal-fde2`). Worker `learn-mcp-step-13`, D1 `learn-mcp-step-13-auth` (auth migrations applied), KV `learn-mcp-step-13-cache`, queues `learn-mcp-step-13-order-imports` and `-dlq`, Hyperdrive `learn-mcp-step-13-shared` (branch step-13, database neondb) and `learn-mcp-step-13-enterprise` (branch step-13, database enterprise), both logging in as `stockroom_worker` with caching **disabled** (checked with `wrangler hyperdrive get`), and the Workflow `learn-mcp-step-13-sales-report`.
- Neon project `learn-mcp-step-12`: new branch `step-13` (from `step-12`) and `step-13-dev` (from `step-12-dev`). Migration 0013 applied on `neondb`, `enterprise` and the dev branch.
- Hyperdrive on the second account: 4 of 10 used.
- `compatibility_date` is 2026-12-06, not the creation day (2026-12-07): the pinned Wrangler's runtime does not accept a newer date yet.

## The plan in plain words
- **Durable execution.** The report runs as named steps. Cloudflare saves each finished step's result, so after a crash or a redeploy the run continues and finished steps are not run again.
- **Retries.** Every database step retries up to 3 times (10 s, 20 s, 40 s apart), with at most 1 minute per try.
- **Waiting.** `step.waitForEvent` pauses the run until an admin approves (at most 7 days). A paused run uses no CPU. `step.sleep` would pause for a fixed time; this report never needs to wait for a time, only for a person, so it uses waitForEvent only.
- **Queue or Workflow?** Step 12's import is many independent rows: a queue. A report is one job with ordered steps and a wait: a Workflow.

## What I built
- **Migration 0013**: table `sales_reports` (one row per report: status, current stage, summary, who asked, who approved, why it stopped), with forced row-level security like every business table. The server may SELECT, INSERT and UPDATE, never DELETE or TRUNCATE.
- **The Workflow `SalesReportWorkflow`** (`src/report-workflow.ts`; each step's work is plain TypeScript in `src/reports.ts`). Its params are the tenant envelope (orgId, userId, requestId) plus the report ID and year. Steps:
  1. `check the report`: the row must be in the envelope's company, asked for by the envelope's user, and still running. The requester must still be a member.
  2. `read orders page N`: 100 order lines per page, keyset paging (date, order, product), so a new order mid-run cannot move a line between pages. Read-only apart from the stage text, so a retry reads the same page.
  3. `compute totals`: pure arithmetic (by month, top 10 products and customers), so the same pages always give the same totals.
  4. `save report`: re-checks the requester, then saves the summary with `UPDATE ... WHERE status = 'running'`, so a retry changes nothing.
  5. `wait for approval`: waitForEvent (7 days), then `expire report` if nobody approves.
  6. `publish report`: re-checks in D1 that the approver is **still an admin** of the envelope's company and the requester is **still a member**; if not, the report is refused with a reason. Then `UPDATE ... WHERE status = 'awaiting_approval'`.
  - If a step still fails after its retries, a `mark failed` step records why and the run errors.
- **Tools:** `start_sales_report` (records the report, starts the run with the report ID as its instance ID, answers at once), `get_report_status` (stage, status, error, totals once computed; your own reports, or any report of your company if you are an admin), `approve_report` (admins only, and only a report that is awaiting approval). Rate-limited like the other write tools. Logs start with `org:<orgId>:req:<requestId>:`.

## Tenant isolation
- The company comes only from the verified token, then from the run's envelope. No tool takes a company or user ID.
- Ownership is checked in Neon first: the report row must be in the caller's company (`org_id = $1` plus row-level security). Only then is Cloudflare asked about the run, so another company's report ID never reaches the Workflow.
- Every step runs through the step 7 tenant router (`forTenant`), so row-level security applies.

## Tests
- Full run: **17 files, 204 tests, all passed** (`npm test`). Typecheck passed.
- New `test/reports.test.ts` (12 tests):
  - totals by month, product and customer;
  - end to end through `/mcp` and the real local Workflow: start, wait for approval, totals equal a direct SQL query, approve, published;
  - a future year is refused, and a report still running cannot be approved;
  - a member cannot approve and cannot see a colleague's report;
  - **another company's admin gets "not found" for status and approval**;
  - **a forged run (company B's envelope with company A's report ID) writes nothing**;
  - **the approver demoted between approval and publish: refused, not published**;
  - the requester removed while the report waits: refused;
  - the requester removed before the run starts: no report;
  - a step that fails twice is retried and the run finishes;
  - a step that keeps failing marks the report failed;
  - no approval in time: the report expires.
- The cross-tenant data matrix now covers `sales_reports` and the three new tools.

## Deploy
- Deployed `learn-mcp-step-13` (version 2f8718fb), with the Workflow `learn-mcp-step-13-sales-report`. `BETTER_AUTH_SECRET` set.
- Smoke check: `/mcp` without a token answers 401 with a `WWW-Authenticate` header pointing at `/.well-known/oauth-protected-resource/mcp`, and the OAuth metadata names `https://learn-mcp-step-13.daniyal-fde2.workers.dev/api/auth`.

## Tested in Claude (claude.ai, 7 Dec 2026)
- Connected the step 13 `/mcp` URL, signed up a new user, and gave the company the demo data (`npm run setup-company`).
- "2026 ki sales report bana do": I got report `RPT-6D8E6591655C` at once. The status went to **awaiting approval** with the year's totals: 112 orders, 1,069 units, revenue 609,150, best month October 2026.
- "Han krdo" (approve, as the company admin): status **published** (`claude.png`).
- "2030 ki report bana do": Claude refused this itself, **without calling the tool** (`claude-2030.png`). So the server's refusal of a future year is proven by the automated test (`reports.test.ts`), not by this screenshot.

## Tested in ChatGPT (second account, its own company, 7 Dec 2026)
- "2026 ki sales report bana do": a new report id came back, with the same demo totals as the other company (112 orders, 1,069 units, PKR 609,150) and a month-by-month table. The demo data is the same, but it is this company's own copy.
- "Meri report ka status batao": **awaiting approval**, waiting for a company admin.
- **Isolation:** "Report RPT-6D8E6591655C ka status batao" (the Claude company's report) answered that the report was **not found** in this company's records (`chatgpt.png`).
- ChatGPT did not approve its report, so its status stayed **awaiting approval**.
- Database check (read-only): the two reports are in different companies. `RPT-6D8E6591655C` is in the Claude company and **published**. `RPT-259002E44587` is in the ChatGPT company and **awaiting_approval**.

## Reflection
- **What I learned:** a long job like a year-end report should not run inside one tool call. A Workflow runs it as named steps, saves each step's result, retries what fails, and can wait days for an admin's approval without using any CPU.
- **What was hard and how I got past it:** the run continues long after the request that started it, so who has the right to publish may have changed by then. I handled it by checking membership and the admin role again in D1 right before publishing, and a test demotes the approver to prove it.
- **What I will learn next on my own:** how MCP Tasks (step 14) can show this same Workflow to Claude as a standard task, so I don't need my own status tools.
