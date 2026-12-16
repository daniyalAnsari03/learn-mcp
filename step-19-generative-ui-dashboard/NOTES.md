https://learn-mcp-step-19.daniyal-fde3.workers.dev/mcp

Production smoke checks passed. Anonymous tools/list received HTTP 401 with a metadata challenge. The protected-resource document returned HTTP 200 and identified this exact /mcp URL. D1 recorded OAuth consent for Claude and ChatGPT. The company received 123 demo orders with 215 lines. A tenant-scoped read as stockroom_worker returned 10 orders, 104 units and PKR 50,075 for November 2026. Two different intents gave two different dashboards in both clients. "Show November 2026 sales by customer with headline figures" gave KPI cards plus a customer revenue chart ([Claude](claude.png), [ChatGPT](chatgpt.png)). "Show recent November 2026 orders alongside a blank new order form" gave an orders table plus an empty order form ([Claude](claude-2.png), [ChatGPT](chatgpt-2.png)).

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
- The dashboard, widget, skills and cross-tenant checks include shared and dedicated company markers, invalid inputs, empty personal work and text fallback. `npm run eval:dashboard` passed 20/20. On 16 December, vitest events and sales passed 37/37 and `integration-two-users` passed 5/5.
- **Client evals: Claude 20/20, ChatGPT 20/20.** Every case ran as the first message of a fresh chat, without naming the tool. I did not trust the screenshot alone: for every case I checked the Worker logs (`cf o11y`) and saved the screenshot only if exactly one expected tool call appeared. Claude ran as company A; ChatGPT ran as company B (a new account). Screenshots are in `evals/screenshots/claude/` and `evals/screenshots/chatgpt/`.
- Local React rendering covered all seven panel types. The hostile customer label rendered as escaped text. The fixture used a draft and import plus an empty report panel.
- Local OAuth discovery returned the localhost resource and an unauthenticated MCP request returned 401. Inspector stopped at the sign-in challenge.

## Tenant isolation: two companies, two clients

Company A (Claude) and company B (ChatGPT, new account) each have 124 orders. The company comes only from the verified sign-in token; no tool takes a company or user id. So typing "Company A" in a ChatGPT prompt does not give B any of A's data.

| Test | Who asked | Server answer (from the logs) | Screenshot |
| --- | --- | --- | --- |
| B creates its own order SO-WE89CEFA19 | B | create_order ok | [1](chatgpt-isolation-1-b-order.png) |
| B lists its orders | B | list_orders ok, only B's orders | [4](chatgpt-isolation-4-b-own-orders.png) |
| B reads its own order | B | get_order ok | [5](chatgpt-isolation-5-get-own-order.png) |
| B asks for A's order SO-W64DD7B44A | B | get_order: not found | [6](chatgpt-isolation-6-get-a-order-not-found.png) |
| B asks for a made-up id SO-ZZZZ999999 | B | get_order: not found | [7](chatgpt-isolation-7-fake-id-not-found.png) |
| A asks for B's order SO-WE89CEFA19 | A | get_order: not found | [A→B](claude-isolation-a-get-b-order-not-found.png) |

Another company's order and an id that does not exist get the same "not found" (`src/orders.ts`), so a caller cannot even learn that another company's order exists. The draft, import and report panels in ChatGPT were empty because company B never made any, and A's draft or import never appeared there.

## Problems and how I solved them

- **ChatGPT said "not found" without calling the tool.** It answered "Order not found" for B's own order. The Worker logs showed no `get_order` call at that time, so it was not a server bug. When the prompt named the tool, the call reached the server and the order was found. I deleted the two screenshots that had no server call behind them.
- **Claude did not show the dashboard on the first message.** Tool permissions ("Needs approval") and the connector picker ("Continue, using step-19") got in the way, so the first message was not the tool choice. I set the tools to Always allow and started each prompt with "Using step-19,".
- **Claude missed panels for draft, import and report requests.** I added one rule and two examples to the `show_sales_dashboard` description (use it for two or more of totals, chart, orders, draft, import, report or form together), ran the checks again and deployed.
- **One tool description named a tool that does not exist.** `list_recent_events` said `get_sales_dashboard`; I changed it to `show_sales_dashboard`.
- **GitHub raised a secret-scanning alert** for a `whsec_` value in `step-15-events/test/events.test.ts:130`. It is the public test example from the Standard Webhooks specification, not a key from my accounts and not in any `.dev.vars`, so I closed it as "Used in tests" and did not need to rotate anything.

## When to compose a screen

A sales manager can put revenue, product rankings and recent orders together to investigate a change. A dispatcher can check a draft and an import without changing either. A fixed form works better for repeated entry because the fields stay in a familiar order. Report approval stays an explicit, permission-checked action.

## Reflection

- What I learned: screenshot par bharosa nahi karna, server ke logs se confirm karna ke tool asal mein chala. ChatGPT ne ek dafa bina tool chalaye "not found" likh diya tha, logs ne pakda. Aur company sirf login token se aati hai, prompt mein "Company A" likhne se B ko A ka data nahi milta.
- What was hard and how I got past it: Claude mein dashboard pehle message par nahi aa raha tha, permission aur "Continue, using step-19" beech mein aa jata tha. Tools ko Always allow kiya aur har prompt "Using step-19," se shuru kiya, phir 20/20 pass hue.
- What I will learn next on my own: Stripe test mode aur usage limits (step 20), aur Cloudflare logs ko aur achhi tarah filter karna.
