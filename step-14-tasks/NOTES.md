# Step 14 – Long-Running Work with Tasks

**Live /mcp URL:** https://learn-mcp-step-14.daniyal-fde2.workers.dev/mcp

Done when: a client with the Tasks extension gets a task back at once from generate_sales_report, tasks/get shows it working, then completed with the report as its result, a report over more than one year waits in input_required until the user confirms, tasks/cancel stops the Workflow run, and the tests prove that a task id from another company or a colleague is "Task not found" and that a user removed while the task waits gets it cancelled, not continued.

## Accounts and resources (same second account and Neon project as steps 12 and 13)
- Cloudflare (`daniyal-fde2`): Worker `learn-mcp-step-14`, D1 `learn-mcp-step-14-auth` (auth migrations applied), KV `learn-mcp-step-14-cache`, queues `learn-mcp-step-14-order-imports` (+ `-dlq`), Hyperdrive `learn-mcp-step-14-shared` and `learn-mcp-step-14-enterprise` (branch step-14, role `stockroom_worker`, caching **disabled**, checked with `wrangler hyperdrive get`), Workflow `learn-mcp-step-14-sales-report`.
- Neon project `learn-mcp-step-12`: branches `step-14` (from `step-13`) and `step-14-dev` (from `step-13-dev`). Migration 0014 applied on `neondb`, `enterprise` and the dev branch.
- `compatibility_date` is 2026-12-06: the pinned Wrangler's runtime does not accept a newer date yet.

## Client support
- **Claude:** this step's README says Tasks is generally available in Claude and Claude Code for Pro, Max and Ultra plans (24 Nov 2026). My plan is Pro, so check it in claude.ai. If Claude does not show a task, `start_sales_report` and `get_report_status` (with the TaskStatus widget) still work.
- **ChatGPT:** the client support matrix lists no Tasks support. The fallback tools are used there.

## The plan in plain words
- **One id for everything.** A task id = a report id = the Workflow instance id (`RPT-…`). Nothing is kept in the Worker's memory. Every `tasks/*` call reads the report row in Neon and the run's status from Cloudflare, so any copy of the Worker can answer.
- **Per request, not per session.** The client says "I support Tasks" in each request's `_meta` (`io.modelcontextprotocol/clientCapabilities`). Only then does `generate_sales_report` return `{ resultType: "task", taskId, status: "working", pollIntervalMs: 3000 }`. Without it the client gets the plain result, and `tasks/*` answer -32021 (missing capability).
- **Status mapping:**

  | Report status | Task status |
  | --- | --- |
  | running | `working`, with the stage as `statusMessage` |
  | confirming | `input_required` |
  | awaiting_approval or published | `completed`, with the report as `result` |
  | refused, expired or failed | `completed` with `isError` |
  | cancelled | `cancelled` |
- **input_required.** A report over more than one year (`years` 2 or 3) first counts its order lines. Then the task waits with an elicitation form: "This report reads N order lines, continue?". The Workflow waits with `step.waitForEvent` (1 day). The answer comes with `tasks/update`.
- **The answer is checked.** It must come from the same company (the task is loaded under the caller's company) and the same user (`by` is checked in the Workflow). That user must still be a member when the answer arrives. If not, the report is cancelled with a clear reason.
- **Cancel.** `tasks/cancel` marks the report cancelled first, so `tasks/get` says so at once, and then terminates the Workflow run.
- **Fallback for clients without Tasks.**
  - `start_sales_report` and `get_report_status` are kept.
  - A report over more than one year asks with the plain two-call pattern: the first call is refused with "call again with confirm_large: true".
  - The TaskStatus widget polls `get_report_status` every 3 seconds.
- **SDK gap.** The MCP SDK we use (2.4.0) has no Tasks support yet, so `src/tasks.ts` adds the three `tasks/*` handlers and the capability by hand. It wraps `tools/call` only for `generate_sales_report` and only when the client declared Tasks. The SDK hands the request's capabilities to handlers as `ctx.mcpReq.envelope`, and the answers to `tasks/update` as `ctx.mcpReq.inputResponses`, not in `params`.

## Tenant isolation
- No tool or `tasks/*` method takes a company or user id. A task is loaded with the caller's company from the token, plus row-level security, and the caller as the requester.
- Another company's task id, or a colleague's, gets exactly the same -32602 "Task not found" as an id that never existed. That applies to `tasks/get`, `tasks/update` and `tasks/cancel`, and the other task is untouched.

## Tests
- Full run: **18 files, 214 tests, all passed** (`npm test`). Typecheck passed.
- New `test/tasks.test.ts` (10 tests):
  - `server/discover` declares the extension;
  - a Tasks client gets a task, which goes working → completed with the report;
  - without Tasks, the plain result, and -32021 on `tasks/*`;
  - the two-call fallback with `confirm_large`;
  - **another company and a colleague get "Task not found" on get, update and cancel, and A's task stays untouched**;
  - the elicitation form, then yes → the report, and an answer to the wrong key is ignored;
  - no → cancelled;
  - **`tasks/cancel` terminates the Workflow run**;
  - **the user removed while the task waits in input_required → cancelled with a reason, and the user can no longer reach /mcp (403)**;
  - an answer from someone other than the requester → cancelled.

## Deploy
- Deployed `learn-mcp-step-14` (version 357f0766), with the Workflow `learn-mcp-step-14-sales-report`. `BETTER_AUTH_SECRET` is set.
- Smoke check: `/mcp` without a token answers 401 with a `WWW-Authenticate` header that points at `/.well-known/oauth-protected-resource/mcp`, and that document names `https://learn-mcp-step-14.daniyal-fde2.workers.dev/api/auth`.

## Test plan in each client
1. Connect the `/mcp` URL above. Sign up, then tell Claude (in the project thread) to run `npm run setup-company -- <orgId> a` in step-14-tasks, which gives your new company the demo data.
2. **Start:** "Make the 2026 sales report." Claude with Tasks should show a task. Without Tasks, you see the report id and the TaskStatus widget.
3. **Watch:** "What is the status of my report?" (`get_report_status`), or watch the task's progress.
4. **Confirm:** "Make a sales report for 2025 and 2026." With Tasks, a confirmation form. Without Tasks, the model asks you, then calls again with `confirm_large`.
5. **Cancel:** start a two-year report and cancel it while it waits (task cancel in Claude, if offered).
6. **Retrieve:** when it is completed, ask for the totals. An admin can then `approve_report`.

## Tested in Claude (claude.ai free account, 7 Dec 2026)
- **Tasks:** this Claude account did not use the Tasks extension (it is a free account, and the README says Tasks is on Pro, Max and Ultra). The fallback path worked instead.
- "2026 ki sales report bana do": report `RPT-0660EFFD7B14` started. The **TaskStatus widget** showed it **awaiting approval** with the month table and totals (112 orders, revenue 609,150). "Meri report ka status kya hai?" showed the same (`claude.png`).
- "2025 aur 2026 dono saal ki report bana do": Claude first asked me to confirm because the report is bigger. After my "ha" it ran report `RPT-8F3BFAACEBA0` for 2025–2026, which reached **awaiting approval** (123 orders, revenue 662,380) (`claude-2years.png`).
- "Ek aur 2025-2026 report shuru karo": report `RPT-E86F7150E48C` started **without asking me** (`claude-second-2years.png`). The database shows all three reports in my company, all awaiting approval.
- **What this shows (honest):**
  - In the two-call fallback the MODEL sets `confirm_large: true`, so a model can skip asking the user. The real confirmation is the Tasks path (an elicitation form answered with `tasks/update`), which is proven by the automated tests.
  - Without Tasks there is no cancel button, so cancelling is proven only by the automated test (`tasks/cancel` terminates the Workflow run).
  - Step 16 (elicitation confirmations, with a sealed `requestState`) is the place to make the fallback confirm through the client instead of the model.

## Tested in ChatGPT (second account, its own company, 7 Dec 2026)
- ChatGPT has no Tasks support, so the fallback was used. "2026 ki sales report bana do": report `RPT-8099E7CC6C35` started. The **TaskStatus widget** opened and showed **awaiting approval** with the month table (112 orders, 1,069 units, PKR 609,150).
- **Isolation:** "Report RPT-0660EFFD7B14 ka status batao" (the Claude company's report) answered that the report was **not found** in this company's reports (`chatgpt.png`).
- **DB check (read-only, 7 Dec):** `sales_reports` shows the three Claude reports under the Claude company's `org_id` and `RPT-8099E7CC6C35` under the ChatGPT company's `org_id`, all awaiting_approval. No report is shared between the two companies.

## Reflection
- **What I learned:** a task is only a standard "face" for work that already runs somewhere else. Here the task id is the Workflow's id, and every `tasks/get` reads the real state from Neon and Cloudflare, so nothing lives in the Worker's memory.
- **What was hard and how I got past it:** the SDK has no Tasks support yet, so the handlers had to be added by hand. In Claude and ChatGPT the fallback ran, and I saw the model start a two-year report without asking me. I wrote that down honestly: the real confirmation (an elicitation form) is proven by the tests, and step 16 has to fix the fallback.
- **What I will learn next on my own:** how elicitation with a sealed `requestState` (step 16) can make a confirmation come from the user, not from the model.
