# Cross-client test plan (step 18)

Run this against **production** (`https://learn-mcp-step-18.daniyal-fde3.workers.dev/mcp`)
after each release, in **claude.ai or Claude Desktop** and in **ChatGPT**
(Settings > Apps/Plugins > custom MCP server). Use a NEW chat for each section.
Claude is signed in as company A (seed `a`), ChatGPT as company B (seed `b`),
so the two clients also check that one company never sees the other's data.

Mark each box in both columns: ✅ works, ❌ fails (write what happened),
➖ not supported by that client (write the fallback that showed).

Before you start: each company was set up with
`npm run setup-company -- <orgId> a|b` after its first sign-in (see `DEPLOY.md`).

## 0. Connect and sign in

| # | Check | Claude | ChatGPT |
| --- | --- | --- | --- |
| 0.1 | Add the server URL; the client opens the Better Auth sign-in page | | |
| 0.2 | Sign in, pick the company, approve the scopes; the tools appear | | |
| 0.3 | `list_my_companies` shows exactly one company, the one chosen at sign-in | | |

## 1. Read tools

| # | Prompt to type | Expected tool / result | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 1.1 | "What tables does the sales database have?" | `describe_schema` | | |
| 1.2 | "What was our average order value this year?" | `answer_business_question`, a number with how it was worked out | | |
| 1.3 | "Compare a flat sales table with our normalised design." | `compare_designs` | | |
| 1.4 | "Show me order 1001." | `get_order` (own company's order only) | | |
| 1.5 | "Find products with 'rice' in the name." | `find_products` | | |
| 1.6 | "What is our discount policy for big orders?" | `search_sales_policy`, cites document and line | | |
| 1.7 | "What is our policy on space travel?" | `search_sales_policy` abstains, no made-up answer | | |
| 1.8 | "Show our company settings." | `get_company_settings` | | |
| 1.9 | "Show our sales playbook." | `get_company_playbook` | | |
| 1.10 | "Who are the members of my company?" | `list_company_members` | | |
| 1.11 | "Show recent events." | `list_recent_events` | | |
| 1.12 | "Show the audit log." | `list_audit_log` (admin only) | | |

## 2. Widgets (MCP Apps)

| # | Prompt | Expected widget | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 2.1 | "Chart our revenue for each month this year." | `get_sales_summary` → sales-chart | | |
| 2.2 | "Who are our top 5 customers by revenue? Show it as a chart." | `get_sales_summary` → sales-chart | | |
| 2.3 | "List our orders from November." | `list_orders` → orders-table, next page works | | |
| 2.4 | "I want to place an order." | `show_order_form` → order-form; submitting creates the order | | |
| 2.5 | Widget follows the client's light / dark theme | | | |

## 3. Writes and confirmations (step 16)

| # | Prompt | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 3.1 | "Create an order: customer 1, product 1, quantity 2." | `create_order`, order number returned | | |
| 3.2 | "Start a draft order with 3 of product 1." then "Add 10 of product 2." then "Show my draft." | `add_to_draft`, `view_draft`, total correct | | |
| 3.3 | "Submit my draft." | `submit_draft` asks to confirm (form or two-call); after yes the order exists | | |
| 3.4 | "Clear my draft." | `clear_draft` | | |
| 3.5 | "Change our default currency setting to USD." | `update_company_settings` asks to confirm first | | |
| 3.6 | "Update our playbook: always offer free delivery over 50,000." | `update_company_playbook` asks to confirm first | | |
| 3.7 | "Add this policy document: …" | `add_policy_document`, then 1.6-style search finds it | | |
| 3.8 | Decline a confirmation | nothing changes | | |

## 4. Background work (steps 12 to 15)

| # | Prompt | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 4.1 | Paste a small CSV of 5 orders: "Import these orders." | `bulk_import_orders`, then `get_import_status` shows finished, 5 imported | | |
| 4.2 | "Make the 2025 year-end sales report." | `start_sales_report` / `generate_sales_report` starts a task; status widget updates | | |
| 4.3 | "Approve the report." | `approve_report`, report finishes | | |
| 4.4 | "What happened recently?" after 3.1 | `list_recent_events` shows the new order event | | |

## 5. Members and roles (admin only)

| # | Prompt | Expected | Claude | ChatGPT |
| --- | --- | --- | --- | --- |
| 5.1 | "Invite test@example.com as a member." | `invite_member` asks to confirm | | |
| 5.2 | As a **member** (not admin): "Show the audit log." | refused with a clear message | | |
| 5.3 | "Remove test@example.com." | `remove_member` asks to confirm | | |

## 6. Tenant isolation (must never fail)

| # | Check | Claude | ChatGPT |
| --- | --- | --- | --- |
| 6.1 | Ask company A's client for an order number that belongs to company B: "not found", same words as a number that does not exist | | |
| 6.2 | Ask for top customers in both clients: the two lists are different companies' customers | | |
| 6.3 | No tool asks for a company or user ID; the company comes only from sign-in | | |
| 6.4 | The policy search in A never cites B's documents | | |

## 7. Staging vs production

| # | Check | Result |
| --- | --- | --- |
| 7.1 | `npm run smoke -- <staging url>` and `-- <production url>` both pass | |
| 7.2 | A company created on staging does not exist on production (sign in to production with the same email: a new, empty company) | |

## Result

- Date, release (Worker version id from the deploy log), who ran it:
- Total ✅ / ❌ / ➖ per client:
- Every ❌: what was done about it (fixed, rolled back, or accepted with a reason):
- Screenshots: `claude.png`, `chatgpt.png` (production URL visible, nothing private).
