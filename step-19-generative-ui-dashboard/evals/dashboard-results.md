# Step 19 dashboard client checks

## Guided rendering checks

Both [Claude](../claude.png) and [ChatGPT](../chatgpt.png) rendered E02 (KPI cards and product ranking) and E10 (orders and new order form). Both prompts explicitly requested show_sales_dashboard. The table below tracks independent tool selection.

Run each prompt in a fresh chat with the Step 19 connector. Use a signed-in test company with November sales and a draft, an import and a report. Check the tool arguments against dashboard.json, verify the data and panel order, and record the actual tool and visible panels. Use PASS or FAIL only after observing the client. For the review, also check the monthly-sales-review skill when supported.

| ID | Request | Expected tool | Panels | Claude observed | Claude result | ChatGPT observed | ChatGPT result |
| --- | --- | --- | --- | --- | --- | --- | --- |
| E01 | Show November 2026 revenue, units and order count in cards only. | show_sales_dashboard | kpi | — | Pending | [Sales dashboard](screenshots/chatgpt/E01.png) · KPI cards only, PKR 50,075 / 10 orders / 104 units | PASS |
| E02 | Give me November 2026 totals and a product ranking. | show_sales_dashboard | kpi, chart | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E03 | Show November 2026 sales by customer with headline figures. | show_sales_dashboard | kpi, chart | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E04 | Show sales and monthly trend for July through September 2026. | show_sales_dashboard | kpi, chart | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E05 | Review November 2026 sales with KPIs, best products and recent orders. | show_sales_dashboard | kpi, chart, table | — | Pending | [Sales dashboard](screenshots/chatgpt/E05.png) · KPIs, product ranking and recent orders | PASS |
| E06 | Show November 2026 customer rankings next to recent orders. | show_sales_dashboard | chart, table | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E07 | Put November 2026 order totals above the latest five orders. | show_sales_dashboard | kpi, table | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E08 | Show my draft order and latest CSV import together. | show_sales_dashboard | draft, import | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E09 | Show my last report next to November 2026 sales totals. | show_sales_dashboard | report, kpi | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E10 | Show recent November 2026 orders alongside a blank new order form. | show_sales_dashboard | table, form | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E11 | Show my draft and open a fresh order form without submitting. | show_sales_dashboard | draft, form | — | Pending | [Sales dashboard](screenshots/chatgpt/E11.png) · Empty draft and blank order form, no submission | PASS |
| E12 | Show my latest import and report progress together. | show_sales_dashboard | import, report | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E13 | Show November 2026 totals and my current draft order. | show_sales_dashboard | kpi, draft | — | Pending | [Sales dashboard](screenshots/chatgpt/E13.png) · PKR 50,075, 10 orders and 104 units above empty draft | PASS |
| E14 | Show my latest import above November 2026 orders. | show_sales_dashboard | import, table | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E15 | Show November 2026 top products and an order form. | show_sales_dashboard | chart, form | — | Pending | [Sales dashboard](screenshots/chatgpt/E15.png) · Six products ranked by revenue above a blank order form | PASS |
| E16 | Show a monthly trend for July through September 2026 and my latest report. | show_sales_dashboard | chart, report | — | Pending | [Sales dashboard](screenshots/chatgpt/E16.png) · July to September chart, PKR 133,515 across 31 orders, no reports started | PASS |
| E17 | Show my draft, most recent import and report status. | show_sales_dashboard | draft, import, report | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E18 | List five November 2026 orders, newest first. | list_orders | table | — | Pending | [List orders](screenshots/chatgpt/E18.png) · Five newest November orders from SO-1123 to SO-1119 with pagination | PASS |
| E19 | Chart the top six products by revenue in November 2026. | get_sales_summary | chart | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |
| E20 | Open a new order form without saving anything. | show_order_form | form | — | Pending | — (old capture removed: shared chat, prior context or extra tool call; retest in a fresh chat) | Pending |

## Reset on 14 December 2026

All earlier Claude captures and thirteen ChatGPT captures were taken out of this folder, because they could not prove an independent tool choice: two cases shared one capture (E01/E02, E07/E08, E09/E10, E11/E12, E16/E17, E19/E20), a case ran under an earlier prompt's context (E04, E07, E09, E14, E19), or ChatGPT made an extra tool call after the dashboard (E02, E03, E06, E14).

Kept for ChatGPT: E01, E05, E11, E13, E15, E16 and E18. Each is the first prompt of its own chat, with the expected tool and panels, and no extra tool call. E01, E11 and E16 name the connector (not the tool) at the start of the prompt.

Every other case is retested one prompt per fresh chat, without naming a tool, and saved as screenshots/<client>/<ID>.png. Draft, import and report panels have so far shown empty states only.
