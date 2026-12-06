# Step 09 – Generative UI with MCP Apps

**Live /mcp URL:** https://learn-mcp-step-09.daniyal-fde.workers.dev/mcp

Done when: the orders table, sales chart and order form show in both Claude and ChatGPT, and each company sees only its own data in them.

## What I built
- Three React widgets in `widgets/`, each one fixed screen the model can pick (book lesson 20.10):
  - **OrdersTable** for `list_orders`: date, order, customer, units, total, with a **Next page** button. The button calls `list_orders` again from the widget (same filters + `next_cursor`).
  - **SalesChart** for `get_sales_summary`: bar chart in plain SVG (months as a trend, products/customers as a ranking), plus a "Show the numbers" table.
  - **OrderForm** for the new tool `show_order_form`: pick a customer, products and quantities; **Create order** calls `create_order` from inside the widget with `app.callServerTool`, then tells the model quietly with `updateModelContext`.
- Only the standard `@modelcontextprotocol/ext-apps` APIs (`useApp`, `useHostStyles`, `callServerTool`), nothing Claude-only or ChatGPT-only. Host theme (light/dark, colours, fonts) comes in as CSS variables.
- Build: `scripts/build-widgets.ts` bundles each widget with esbuild into one self-contained HTML page (React + SDK inline, no CDN) and writes `dist/widgets.json` (git-ignored). `dev`, `test`, `typecheck` and `deploy` build the widgets first.
- Server: `src/widgets.ts` registers three `ui://learn-mcp/...` resources (`text/html;profile=mcp-app`, empty CSP lists, so a page can load and call nothing outside). Tools point to them with `_meta.ui.resourceUri` (`registerAppTool`). `src/order-form.ts` reads the company's customers and products (max 200 each).
- Tool descriptions rewritten so the model picks: see orders = **table**, totals/trend/ranking = **chart**, new order without all details = **form**.
- Every widget tool still returns a short text answer + structured data, so a client without widgets still works.
- Test host: `npm run preview:widgets` (http://localhost:8790) shows each widget with sample data, a light/dark switch, fake tool calls and an error state.

## Tenant isolation
- The widget pages hold no data. Data reaches a page only in a tool result, and the tool takes the company from the verified token.
- When a widget calls a tool (Next page, Create order), the call goes through the host to `/mcp` with the user's own token, so the server checks the company, membership and every id again. The widget never sends a company id or a price.
- Names are shown as text by React (never `innerHTML`), so a customer name with HTML in it cannot run code.

## Tested
- `npm test`: 13 files, **143/143 pass** (full run; 3 files that only needed the new tool name added were re-run: 49/49). Typecheck (server + widgets) passes.
- New `test/widgets.test.ts`: tools link to the right `ui://` page; the 3 pages are listed with the MCP Apps mime type; each page is one HTML file with no outside scripts and no business data; pages refused without a token; each widget tool returns text + data under 130 KB; the order form lists only the caller's customers/products; the form's `create_order` works for the caller and refuses another company's ids.
- The RLS data matrix and the cross-tenant suite now include `show_order_form` and the widget resources.
- Test host in the browser: table, Next page, chart, dark theme, form create, and error state all worked; a customer name with `<img onerror>` showed as plain text.
- Deployed and tested with two companies:
  - Claude, Daniyal's company (shared): orders table, revenue chart and order form all rendered; form created order SO-WBA7930233 for "Daniyal Only Traders" (claude.png).
  - ChatGPT, HEer's company (dedicated enterprise database): orders table and chart rendered (chatgpt.png); order form created SO-WDC21C04C0 for Clifton Mart (chatgpt-2.png).
  - Checked in Neon: SO-WBA7930233 is only in the shared database under Daniyal's company, SO-WDC21C04C0 only in the enterprise database under HEer's company.
- Client difference seen: in Claude the chart showed inside a box with its own scroll bar; ChatGPT showed it at full height.

## Changes from the README / my decisions
- Bundler: esbuild (already used by Wrangler) instead of Vite, one small script.
- A page is about 875 KB before compression (React DOM + the SDK with its MCP client and Zod; our code is ~5 KB). It loads once per chat, not with every result.
- New read-only tool `show_order_form` opens the form; `create_order` stays visible to the model too, for clients without widgets.
- Neon branch step-09 (from step-08), Hyperdrive learn-mcp-step-09-shared and -enterprise (caching off), D1 learn-mcp-step-09-auth, KV learn-mcp-step-09-cache.

## Reflection
- Learned: a widget is just a `ui://` HTML page that the tool points to; the data still comes from the tool, so the security stays on the server.
- Hard: the widget page was big (~875 KB) and blank pages are hard to debug; a small test host with sample data showed each state before trying Claude and ChatGPT.
- Next: how step 19 lets the model build a screen from approved parts instead of picking one fixed screen.
