https://learn-mcp-step-19.daniyal-fde3.workers.dev/mcp

Production smoke checks passed. Anonymous tools/list received HTTP 401 with a metadata challenge. The protected-resource document returned HTTP 200 and identified this exact /mcp URL. D1 recorded OAuth consent for Claude and ChatGPT. The company received 123 demo orders with 215 lines. A tenant-scoped read as stockroom_worker returned 10 orders, 104 units and PKR 50,075 for November 2026. [Claude](claude.png) and [ChatGPT](chatgpt.png) both displayed the same November totals with a product revenue chart. A second request displayed five recent orders alongside a blank order form.

## Dashboard brief

Stockroom managers ask a sales question in chat. The model chooses the smallest useful set of panels in display order. Use show_sales_dashboard for combined views and KPI cards. Use the dedicated tools for individual actions and filtered lists. The monthly-sales-review skill adds targets and comparison to the review.

| Intent | Tool | Panels |
| --- | --- | --- |
| How did we do last quarter? | show_sales_dashboard, group_by month | kpi, chart |
| Give me just today's headline figures | show_sales_dashboard | kpi |
| Rank our products alongside recent orders | show_sales_dashboard, group_by product | chart, table |
| Which customers drive this month's revenue? | show_sales_dashboard, group_by customer | kpi, chart |
| Review November against our target | monthly-sales-review → show_sales_dashboard, get_sales_summary, company playbook | kpi, chart, table |
| Check my draft and latest import | show_sales_dashboard | draft, import |
| Compare the last report with current totals | show_sales_dashboard | report, kpi |
| Take an order alongside the latest orders | show_sales_dashboard | table, form |
| Browse orders for a specific customer | list_orders | table |
| Generate an annual report | generate_sales_report, get_report_status | report |

The date range applies to sales totals, charts and the order list. Drafts, catalog choices and the latest import or report have their own time context. A report request reads its saved record before querying the Workflow. Reading the dashboard never starts a job or saves an order.

## Implementation and checks

The show_sales_dashboard tool accepts an ordered list of one to four distinct approved panels. Its strict schema rejects arbitrary HTML, identity fields and reversed dates. The server reads the verified company and user, routes each read through the tenant transaction or the user's Durable Object, and returns text alongside structured data. The form submits through create_order. Pagination uses list_orders with the original date range and cursor.

Step 19 uses cf 1.0, Vite and a typed configuration. Production has its own D1 database, KV namespace, import and event queues with dead-letter queues, and two uncached Hyperdrive configurations on the step-19 Neon branch. Staging needs independent bindings before use.

- TypeScript, architecture rules R1–R8, the Worker build and prebuilt dry-run passed.
- The inherited 282-test run had 271 passes. All 17 user-state tests passed after switching the helper to the exported Durable Object. Three 50-row import tests passed on rerun with a longer network timeout, including the two original timeouts.
- The dashboard, widget, skills and cross-tenant checks include shared and dedicated company markers, invalid inputs, empty personal work and text fallback. The 20 scripted requests passed using expected arguments. Two guided rendering checks passed in both clients. The prompts named the tool explicitly. All 20 ChatGPT requests matched the visible tools and panels. Some shared conversations need fresh-chat confirmation. Claude E01 passed and E05 passed on retry. E02–E04 and E06–E07 missed required panels after deployment. The previous tool title was still visible on E02, E03 and E07. E08–E20 are pending in [the client checklist](evals/dashboard-results.md).
- Local React rendering covered all seven panel types. The hostile customer label rendered as escaped text. The fixture used a draft and import plus an empty report panel.
- Local OAuth discovery returned the localhost resource and an unauthenticated MCP request returned 401. Inspector stopped at the sign-in challenge.

## When to compose a screen

A sales manager can put revenue, product rankings and recent orders together to investigate a change. A dispatcher can check a draft and an import without changing either. A fixed form works better for repeated entry because the fields stay in a familiar order. Report approval stays an explicit, permission-checked action.

## Reflection

What I learned — [add your own observation after the two client runs]
What was hard and how I got past it — [describe one problem you investigated]
What I will learn next on my own — [choose your next question]
