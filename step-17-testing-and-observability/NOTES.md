# Step 17 – Testing, evals and observability

**Live /mcp URL:** https://learn-mcp-step-17.daniyal-fde3.workers.dev/mcp

Done when: can I show that my server's tests run in CI, that all 30 eval prompts work in Claude and ChatGPT, and that one real tool call can be followed in a trace? **Yes.**

## Accounts
- Cloudflare: my third free account (`daniyal-fde3`). Worker `learn-mcp-step-17`, with its own D1, KV, queues, Workflow and two Hyperdrive configs (caching off).
- Neon: my third project, `learn-mcp-step-17`, branch `step-17`. All migrations were run fresh there.

## What I built
- **Integration tests over MCP with two users** (`test/integration-two-users.test.ts`). Ali (company A) creates an order. Sara (company B) cannot see it anywhere:
  - `get_order` gives her the same "not found" as an id that does not exist;
  - it is not in her events;
  - it is not on any page of her `list_orders`.
  - Also: each audit log holds only its own users, drafts are private per user, and a member cannot change settings (403).
- **Evals** (`evals/`):
  - 30 prompts in `prompts.json`, each with the tool it should call.
  - `npm run evals` uses the Claude API's MCP connector.
  - `test/evals.test.ts` checks that every expected tool and argument matches the real schema.
- **Structured logs and spans** (`src/observability.ts`):
  - Every tool call writes one JSON line with org_id, user_id, request_id, tool, outcome, error_type and duration.
  - Argument values, emails and error messages are never logged.
  - Custom spans: `mcp.tool_call`, `neon.transaction`, `queue.send` and `workflow.call`.
- **Architecture rules** (`ARCHITECTURE.md`, `scripts/check-architecture.sh`): 8 rules, for example "only `src/db.ts` may import the database driver". CI runs the check on every push, together with the typecheck and all tests, including the cross-tenant ones.

## Architecture check: my deliberate break
I added `import pg from "pg";` to `src/orders.ts` (a tool module) and ran the check:

```
FAIL R1: only src/db.ts may import the database driver
  R1 src/orders.ts:1:import pg from "pg"; // DELIBERATE VIOLATION (step 17 demo), undone right after
Architecture check FAILED: see ARCHITECTURE.md. Fix the code, or change the rule in its own commit first.
```

It exited with 1. I removed the line, ran it again, and it said `Architecture check passed: R1 to R8 hold.`

## Tests
- Full `npm test`: **278 tests in 23 files, all pass.** One of my new tests had a bug: it asked `list_orders` for 100 rows, and the max is 50. I fixed the test, not the server.
- Then I added one more check (see "What the dashboard showed me").
- After the `db.ts` fix the full run gave 270/278. The 8 failures were timeouts and one "database could not be reached", from a slow Neon (Singapore), not from the code:
  - Run again on their own, `orders`, `rls`, `search` and `user-state` all passed.
  - `imports.test.ts` failed a different test each time at its 120 s limit. With a temporary 10-minute limit all 18 passed (625 s). Then I put the limit back to 120 s.
  - In CI the tests use a local Postgres, so this slowness does not happen there.
- **CI is green** (`ci-passing.png`): the architecture check and all tests, including the cross-tenant suite, pass on every push in about 3.5 minutes. It took two fixes to the workflow file, and the code stayed the same:
  - First CI ran the tests as `postgres`, a superuser. A superuser keeps every right, so the "owner has no TRUNCATE" test failed.
  - Then my CI owner had no BYPASSRLS, so the tests' own owner reads saw 0 rows.
  - Now CI's owner is built exactly like Neon's `neondb_owner` (I checked it on Neon: BYPASSRLS, CREATEDB, CREATEROLE, not a superuser). The app role still has no BYPASSRLS, and a test checks that.

## Evals: manual pass in both clients
I have no Anthropic API credits, so I did **not** run `npm run evals`. The script is written and ready. Instead I ran all 30 prompts by hand in both clients and filled in `evals/results-manual.md`. Screenshots are in `claude-evals-*.png` and `chatgpt-evals-*.png`.

| Client | First try | Final |
| --- | --- | --- |
| Claude | 27/30 | 30/30 |
| ChatGPT | 30/30 | 30/30 |

Claude's 3 first-try misses:
- **E02** (top 5 customers as a chart): it called `answer_business_question` before the chart tool.
- **E03** (Clifton Mart orders): it asked my permission before calling the tool.
- **E28** (import status): I asked it before I had confirmed the import.

After the pass I changed three tool descriptions (see "Tool-set review").

**Tenant isolation, seen in the evals.** My two companies got different policy answers to the same question, because each company only searches its own policies:

| | Claude (company A) | ChatGPT (company B) |
| --- | --- | --- |
| Discount limit | 15% | 8% |
| Report damaged goods within | 7 days | 48 hours |

## What a trace showed me
In one `POST /mcp` trace of 1.63 s (`cloudflare-trace.png`):
- About 440 ms went to D1: checking the token and reading my role again from the database.
- 616 ms was `mcp.tool_call`. Inside it, almost all the time was `neon.transaction` → `connect`.

So the slow part is opening the connection to Neon in Singapore, not my query.

## What the dashboard showed me (and the fix)
- The Events page showed **227 "error" events in one hour**, but the Traces page showed 99 of 100 traces successful.
- The cause: `src/db.ts` logged a `db_connection_error` at error level whenever the connection was closed at the end of a request, even when everything worked.
- First I added a test that a healthy call writes no error-level line. It failed with 3 error lines per call.
- Then I fixed `db.ts`: errors that come after we start closing the connection are ignored. A real drop in the middle of a request is still logged as an error. The test now passes.
- I redeployed (version `9d1132b2`; the tool-set review below redeployed again as `d9d4950e`).

## Tool-set review
Claude listed 6 places where tools overlap (`evals/README.md`). I asked Claude to recommend, and I accepted its recommendations:
- **Yes, changed:**
  - 1: `answer_business_question` and `get_sales_summary` now say which one answers in text and which one draws charts. This should fix Claude's E02 miss.
  - 3: `list_recent_events` now starts with "What happened since the last check".
  - 4: `create_order` now points to `add_to_draft` for an order built over several messages.
- **Yes, kept as they are:** 5 `get_company_playbook` (ChatGPT has no Skills over MCP) and 6 `describe_schema` and `compare_designs`.
- **No:** 2, removing `start_sales_report`. Removing a tool could break existing prompts and gives little benefit, and `generate_sales_report` already passed E25 in both clients.

Only descriptions changed, no schema or behaviour. The evals test still passes, and I redeployed (version `d9d4950e`). I re-ran E02 in a new Claude chat: it **still** called `answer_business_question` first (`claude-evals-02-after-change.png`). So a description change alone was not enough here. The next fix would be to remove the chart-type questions from `answer_business_question`, but that changes the schema, so I left it as an open item.

## Reflection
- What I learned: tests show what works, but the dashboard showed me something the tests did not. A log line at the wrong level looks like a broken server.
- What was hard and how I got past it: running 30 prompts in two clients by hand, without API credits. I kept the order (draft before submit, IMPORT before status) and wrote down every result.
- What I will learn next on my own: how to make the Neon connection faster, because the trace showed it is the slowest part of every call.
