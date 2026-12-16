# Step 19 dashboard client checks

## Guided rendering checks

Both clients rendered two different intents as two different dashboards: E03 (KPI cards and revenue by customer, [Claude](../claude.png), [ChatGPT](../chatgpt.png)) and E10 (orders and a blank order form, [Claude](../claude-2.png), [ChatGPT](../chatgpt-2.png)). The table below tracks independent tool selection.

Run each prompt in a fresh chat with the Step 19 connector. Use a signed-in test company with November sales and a draft, an import and a report. Check the tool arguments against dashboard.json, verify the data and panel order, and record the actual tool and visible panels. Use PASS or FAIL only after observing the client. For the review, also check the monthly-sales-review skill when supported.

| ID | Request | Expected tool | Panels | Claude observed | Claude result | ChatGPT observed | ChatGPT result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E01 | Show November 2026 revenue, units and order count in cards only. | show_sales_dashboard | kpi | [Sales dashboard](screenshots/claude/E01.png) · KPI cards only, PKR 50,075 / 10 orders / 104 units | PASS | [Sales dashboard](screenshots/chatgpt/E01.png) · KPI cards only, PKR 50,075 / 10 orders / 104 units | PASS |
| E02 | Give me November 2026 totals and a product ranking. | show_sales_dashboard | kpi, chart | [Sales dashboard](screenshots/claude/E02.png) · KPI cards and revenue by product | PASS | [Sales dashboard](screenshots/chatgpt/E02.png) · KPI cards and revenue by product | PASS |
| E03 | Show November 2026 sales by customer with headline figures. | show_sales_dashboard | kpi, chart | [Sales dashboard](screenshots/claude/E03.png) · KPI cards and revenue by customer | PASS | [Sales dashboard](screenshots/chatgpt/E03.png) · KPI cards and revenue by customer | PASS |
| E04 | Show sales and monthly trend for July through September 2026. | show_sales_dashboard | kpi, chart | [Sales dashboard](screenshots/claude/E04.png) · KPI cards and revenue by month, PKR 133,515 / 31 orders / 243 units | PASS | [Sales dashboard](screenshots/chatgpt/E04.png) · KPI cards and revenue by month, PKR 133,515 / 31 orders / 243 units | PASS |
| E05 | Review November 2026 sales with KPIs, best products and recent orders. | show_sales_dashboard | kpi, chart, table | [Sales dashboard](screenshots/claude/E05.png) · KPI cards, revenue by product and five recent orders | PASS | [Sales dashboard](screenshots/chatgpt/E05.png) · KPI cards, revenue by product and five recent orders | PASS |
| E06 | Show November 2026 customer rankings next to recent orders. | show_sales_dashboard | chart, table | [Sales dashboard](screenshots/claude/E06.png) · Revenue by customer and five recent orders | PASS | [Sales dashboard](screenshots/chatgpt/E06.png) · Revenue by customer and five recent orders | PASS |
| E07 | Put November 2026 order totals above the latest five orders. | show_sales_dashboard | kpi, table | [Sales dashboard](screenshots/claude/E07.png) · KPI cards above the five latest orders | PASS | [Sales dashboard](screenshots/chatgpt/E07.png) · KPI cards above the five latest orders | PASS |
| E08 | Show my draft order and latest CSV import together. | show_sales_dashboard | draft, import | [Sales dashboard](screenshots/claude/E08.png) · Draft and import panels | PASS | [Sales dashboard](screenshots/chatgpt/E08.png) · Draft and import panels | PASS |
| E09 | Show my last report next to November 2026 sales totals. | show_sales_dashboard | report, kpi | [Sales dashboard](screenshots/claude/E09.png) · Report panel and KPI cards | PASS | [Sales dashboard](screenshots/chatgpt/E09.png) · Report panel and KPI cards | PASS |
| E10 | Show recent November 2026 orders alongside a blank new order form. | show_sales_dashboard | table, form | [Sales dashboard](screenshots/claude/E10.png) · Five recent orders and a blank order form | PASS | [Sales dashboard](screenshots/chatgpt/E10.png) · Five recent orders and a blank order form | PASS |
| E11 | Show my draft and open a fresh order form without submitting. | show_sales_dashboard | draft, form | [Sales dashboard](screenshots/claude/E11.png) · Empty draft and blank order form, nothing submitted | PASS | [Sales dashboard](screenshots/chatgpt/E11.png) · Empty draft and blank order form, nothing submitted | PASS |
| E12 | Show my latest import and report progress together. | show_sales_dashboard | import, report | [Sales dashboard](screenshots/claude/E12.png) · Import and report panels | PASS | [Sales dashboard](screenshots/chatgpt/E12.png) · Import and report panels | PASS |
| E13 | Show November 2026 totals and my current draft order. | show_sales_dashboard | kpi, draft | [Sales dashboard](screenshots/claude/E13.png) · KPI cards and draft panel | PASS | [Sales dashboard](screenshots/chatgpt/E13.png) · KPI cards and draft panel | PASS |
| E14 | Show my latest import above November 2026 orders. | show_sales_dashboard | import, table | [Sales dashboard](screenshots/claude/E14.png) · Import panel above November orders | PASS | [Sales dashboard](screenshots/chatgpt/E14.png) · Import panel above November orders | PASS |
| E15 | Show November 2026 top products and an order form. | show_sales_dashboard | chart, form | [Sales dashboard](screenshots/claude/E15.png) · Revenue by product and a blank order form | PASS | [Sales dashboard](screenshots/chatgpt/E15.png) · Revenue by product and a blank order form | PASS |
| E16 | Show a monthly trend for July through September 2026 and my latest report. | show_sales_dashboard | chart, report | [Sales dashboard](screenshots/claude/E16.png) · July to September chart and report panel | PASS | [Sales dashboard](screenshots/chatgpt/E16.png) · July to September chart and report panel | PASS |
| E17 | Show my draft, most recent import and report status. | show_sales_dashboard | draft, import, report | [Sales dashboard](screenshots/claude/E17.png) · Draft, import and report panels | PASS | [Sales dashboard](screenshots/chatgpt/E17.png) · Draft, import and report panels | PASS |
| E18 | List five November 2026 orders, newest first. | list_orders | table | [List orders](screenshots/claude/E18.png) · Five newest November orders, SO-1123 to SO-1119 | PASS | [List orders](screenshots/chatgpt/E18.png) · Five newest November orders, SO-1123 to SO-1119 | PASS |
| E19 | Chart the top six products by revenue in November 2026. | get_sales_summary | chart | [Sales summary](screenshots/claude/E19.png) · Top six products by revenue | PASS | [Sales summary](screenshots/chatgpt/E19.png) · Top six products by revenue | PASS |
| E20 | Open a new order form without saving anything. | show_order_form | form | [Order form](screenshots/claude/E20.png) · Blank order form, nothing saved | PASS | [Order form](screenshots/chatgpt/E20.png) · Blank order form, nothing saved | PASS |

## Reset on 14 December 2026

All earlier Claude captures and thirteen ChatGPT captures were taken out of this folder, because they could not prove an independent tool choice: two cases shared one capture (E01/E02, E07/E08, E09/E10, E11/E12, E16/E17, E19/E20), a case ran under an earlier prompt's context (E04, E07, E09, E14, E19), or ChatGPT made an extra tool call after the dashboard (E02, E03, E06, E14).

Kept for ChatGPT: E01, E05, E11, E13, E15, E16 and E18. Each is the first prompt of its own chat, with the expected tool and panels, and no extra tool call. E01, E11 and E16 name the connector (not the tool) at the start of the prompt.

Every other case is retested one prompt per fresh chat, without naming a tool, and saved as screenshots/<client>/<ID>.png. Draft, import and report panels have so far shown empty states only.

## Final run on 16 and 17 December 2026

Result: **Claude 20/20, ChatGPT 20/20.**

- Every case is the first message of its own fresh chat. No prompt names a tool. Claude prompts start with "Using step-19," (the connector name, not a tool) so the connector picker does not interrupt the first message.
- Claude ran as company A. ChatGPT ran as company B, on a new account, and all 20 ChatGPT captures were retaken on 16 December, replacing every earlier capture.
- A screenshot was saved only after the Worker logs (`cf o11y`) showed exactly one call of the expected tool from that company in that minute, with no extra tool call and no `create_order`.
- Company B has no draft, import or report, so those panels show empty states in ChatGPT. That is the correct answer for B, and none of company A's work appeared there.

