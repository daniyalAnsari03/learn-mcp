# Step 19 dashboard evaluations

Run `npm run eval:dashboard` to replay the 20 expected calls from `dashboard.json` against the test Worker. For each prompt, start a fresh chat in Claude and ChatGPT, check the model's choice and the rendered panels, and fill in `dashboard-results.md`. The manual release check reads those two result columns. The older `results-manual.md` is a regression fixture.

## Step 17 regression suite

Tests check that the code does the right thing. Evals check that the **model chooses the right tool** (and widget) from our names, descriptions and schemas. A reworded description can pass every test and still make Claude pick the wrong tool, so both are needed.

| File | What it is |
| --- | --- |
| `prompts.json` | 30 realistic requests (manager and staff), each with the expected tool, arguments, acceptable alternatives and widget |
| `results-manual.md` | The manual pass in claude.ai (or Claude Desktop) and ChatGPT: first pass and final result per prompt |
| `results-automated.md` | Written by `npm run evals` (not there until the automated run has been done) |
| `retrieval.json`, `product-codes.json`, `baseline.json` | Step 8's retrieval question set (`npm run eval:retrieval`), unchanged |

`test/evals.test.ts` checks `prompts.json` on every `npm test`: every expected tool and widget exists in the server's real `tools/list`, and every expected argument passes that tool's own input schema. So a renamed tool or a changed schema breaks the build, not the eval.

## The automated run (`npm run evals`)

It needs three values in `.dev.vars` (never committed):

- `ANTHROPIC_API_KEY`: a Claude API key from the Claude Console (each full run is 30 short requests plus up to 8 with real tool results, a few US cents to well under a dollar with the default model).
- `EVALS_SERVER_URL`: the deployed server, `https://learn-mcp-step-19.daniyal-fde3.workers.dev/mcp`.
- `EVALS_ACCESS_TOKEN`: an OAuth access token for that server. Get one with the MCP Inspector: `npx @modelcontextprotocol/inspector`, connect to the URL above with Streamable HTTP, sign in, then copy the access token from the Inspector's authentication panel. Tokens expire, so copy a fresh one right before a run.

Then:

```powershell
npm run evals
```

Part 1 reads the tool definitions from the server's `tools/list`, sends each prompt to Claude with those definitions and reads which tool it chose from the response's `tool_use` blocks, running nothing. Part 2 sends up to 8 read-only prompts with the server attached through the Claude API's MCP connector (beta `mcp-client-2025-11-20`), so those tools really run as the token's user. Write tools are never in part 2, and the connector shows no widgets, so widgets are checked in the manual pass.

**Status (8 Dec 2026):** the script is written but has not been run: there are no Claude API credits on this account. As the submission checklist allows, the manual pass in both clients replaces the automated run (see `results-manual.md` and `NOTES.md`).

## The manual pass

Connect the server in claude.ai (or Claude Desktop) and in ChatGPT, type each prompt from `prompts.json` into a new chat, and fill in `results-manual.md`: which tool was called, whether the right widget showed, PASS or FAIL. When a prompt fails, write down why, change a description only if the whole tool set still makes sense (see the review below), redeploy, and record the final result.

## Review of the whole tool set

Looking at the 31 tools together (not one at a time), these are the places where the model could pick the wrong tool. Each was a proposal for Daniyal to decide; the decisions are in the table after this one.

| # | Overlap | Prompts at risk | Proposal |
| --- | --- | --- | --- |
| 1 | `get_sales_summary` (chart) and `answer_business_question` (text) both answer "best-selling products", "top customers" and "revenue per month" | E02, E06, E08 | Keep both, but make the split explicit in both descriptions: chart/ranking by month, product or customer goes to `get_sales_summary`; named analytical questions (average order value, quiet customers, price history, by city or category) go to `answer_business_question`. Or remove `monthly_revenue`, `top_products` and `best_customers` from `answer_business_question`, since the chart covers them |
| 2 | `start_sales_report` and `generate_sales_report` start the same report (one plain, one as a task) | E25 | Merge: keep `generate_sales_report` (it already falls back to a report_id for clients without Tasks) and remove `start_sales_report` |
| 3 | `list_recent_events` and `list_orders` both answer "any new orders?" | E29 | Rename `list_recent_events` to `whats_new` or start its description with "What happened since…", and say in `list_orders` that "new since last time" questions go to `list_recent_events` |
| 4 | `show_order_form`, `create_order` and the draft tools (`add_to_draft`, `submit_draft`) are three ways to make an order | E15, E16, E19 | Keep: they serve different situations (form, one-shot, built over several messages). Add one line to `create_order`: "to build an order over several messages, use add_to_draft" |
| 5 | `get_company_playbook` repeats what the company-playbook skill gives | E22 | Keep for clients without Skills over MCP (ChatGPT today), as step 10 decided |
| 6 | `describe_schema` and `compare_designs` are teaching tools from step 5 that a sales manager rarely needs | E10, E11 | Keep for now; consider hiding them from the capstone product |

### Decisions (8 Dec 2026)

Daniyal asked Claude to recommend and accepted the recommendations. Only descriptions changed: no schema, behaviour or tool was added or removed.

| # | Decision | What changed |
| --- | --- | --- |
| 1 | Yes | `answer_business_question` now says it answers in text and sends charts, rankings and trends to `get_sales_summary`; `get_sales_summary` sends named text questions (average order value, quiet customers, price changes, by city or category) to `answer_business_question`. This targets Claude's E02 miss |
| 2 | No | Both report tools stay. Removing `start_sales_report` could break existing prompts and clients for little benefit, and `generate_sales_report` already wins in the evals (E25 passed in both clients) |
| 3 | Yes | `list_recent_events` description now starts with "What happened since the last check" |
| 4 | Yes | `create_order` now says: to build an order over several messages, use `add_to_draft` instead |
| 5 | Yes, keep | `get_company_playbook` stays for clients without Skills over MCP |
| 6 | Yes, keep | `describe_schema` and `compare_designs` stay for now |

Tools the 30 prompts do not cover yet: `create_order`, `update_company_playbook`, `remove_member`, `add_policy_document`, `approve_report`, `list_my_companies`, `start_sales_report` (only as an acceptable alternative). Their behaviour is covered by tests; add prompts for them if the manual pass shows confusion.
