# Distribution: Claude's Connectors Directory and ChatGPT's plugin directory

Step 20, prompt 6. This file is the material I would need to list the Stockroom sales server. **Nothing has been submitted**: the step only asks for the preparation. Sources, read on 16 Dec 2026:

- Claude: [Submit a connector](https://claude.com/docs/connectors/building/submission), [Pre-submission checklist / review criteria](https://claude.com/docs/connectors/building/review-criteria), [Directory or custom connector](https://claude.com/docs/connectors/building/directory-vs-custom)
- The `build-mcp-app` skill's [directory checklist](../.claude/skills/build-mcp-app/references/directory-checklist.md)
- OpenAI: [Upload and submit your plugin](https://developers.openai.com/plugins/deploy/submission) and the [plugin guidelines](https://developers.openai.com/plugins/plugin-guidelines) (sections 1.3, 1.4, 4.1, 5.1, 6.1 to 6.3)

Server: `https://learn-mcp-step-20.daniyal-fde3.workers.dev/mcp` (Streamable HTTP, spec 2026-07-28, OAuth through Better Auth).

## 1. Claude Connectors Directory checklist

| # | Requirement (source) | Status | Evidence / what is missing |
|---|---|---|---|
| 1 | Remote MCP server on `https://` (submission) | ✅ | Cloudflare Worker `learn-mcp-step-20`, `/mcp` |
| 2 | OAuth 2.0 for an authenticated service; no static bearer token (submission, skill checklist) | ✅ | Better Auth OAuth with CIMD (step 4, step 16); `/.well-known/oauth-protected-resource` |
| 3 | Every tool has a `title` and the right hints (review criteria, skill checklist) | ✅ | Every tool sets `title` and `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` (`src/server.ts`; step 16 test checks destructive tools ask first). `upgrade_plan` is `openWorldHint: true` (it opens Stripe) |
| 4 | Read and write tools separate; no catch-all tool (review criteria) | ✅ | 34 narrow tools, no generic query or HTTP tool. `answer_business_question` takes a fixed enum, not SQL |
| 5 | Tool names ≤ 64 characters, snake case (review criteria) | ✅ | Longest is `answer_business_question` (24) |
| 6 | Descriptions narrow, accurate, no prompt-injection patterns, no product promotion (review criteria) | ⚠️ to re-read | `upgrade_plan` and `get_my_plan` describe plans and prices. They describe what the tool does, but a reviewer should not read them as promotion. Re-read every description before submitting |
| 7 | Clear, recoverable errors, never a bare "Internal Server Error" (review criteria) | ✅ | `toolError(...)` everywhere; plan limit text says what happened, that nothing changed, and when it resets |
| 8 | Responses reasonably sized (review criteria) | ✅ | Pagination (step 6), widget payloads under budget (step 9) |
| 9 | No reading of Claude's memory, chat history or user files (review criteria) | ✅ | The server reads only its own Neon, D1, KV data |
| 10 | First-party API; the domain matches the service (review criteria) | ❌ missing | The server is on `*.workers.dev`. A listing needs Stockroom's own domain (e.g. `mcp.stockroom.example`) and a public documentation site |
| 11 | No money transfer, crypto or AI media generation (review criteria, compliance step) | ✅ | Payment happens on Stripe's Checkout page, outside the chat; the server only creates a Checkout session and reads Stripe's webhook. It moves no money itself |
| 12 | Widgets: inline height ≤ 500px, no nested scroll, 44pt touch targets, WCAG-AA in both themes, transparent background, `color-scheme` meta, host CSS tokens (skill checklist) | ⚠️ partly checked | Widgets use host CSS variables (`widgets/shared.tsx`). The new `my-plan` widget is short. Touch-target size and contrast are **not measured yet** |
| 13 | External links through `app.openLink`, origins listed in *Allowed link URIs* (skill checklist, submission) | ✅ / to fill | `my-plan` opens the upgrade page with `app.openLink`. Allowed link URI to enter: the server's own origin |
| 14 | 3–5 PNG screenshots, ≥ 1000px wide, cropped to the app's response, no prompt text in the image (submission) | ❌ to take | See section 5 |
| 15 | Listing: name (≤ 100), one-liner (≤ 200), description (≤ 2,000), 1–5 categories, docs URL, privacy policy URL, support contact, icon, slug (submission) | ⚠️ drafted | Draft in section 6. Docs URL, hosted privacy policy URL, support email and icon are missing |
| 16 | Data handling answers: own API, no health data, no sponsored content (submission) | ✅ | Our own API over the company's sales data. No health data. No ads |
| 17 | Test every tool in MCP Inspector and as a custom connector first (review criteria) | ⚠️ | Done for steps 1–19 tools. Step 20 tools tested in the Worker tests; the walk-through in Claude is prompt 7 |
| 18 | A paid Claude plan to submit (submission) | ❓ | Ask: does my Claude Pro plan count for the submitter account? |
| 19 | Compliance: the seven acknowledgments (submission) | ⏳ | Read and tick in the portal at submission time |

**Directory or custom connector?** Stockroom sells to many small distributors with one URL and the company chosen at sign-in, so one directory listing fits ([directory vs custom](https://claude.com/docs/connectors/building/directory-vs-custom)). An enterprise client who wants elevated access can still get a custom connector URL beside the listing. Per-tenant URLs would need the Verified label, and we don't use them.

## 2. ChatGPT plugin directory checklist

| # | Requirement (source) | Status | Evidence / what is missing |
|---|---|---|---|
| 1 | Verified organization; submitter is an org owner (submission, guidelines 2.1) | ❌ | Not set up in the OpenAI platform |
| 2 | Public HTTPS MCP URL, one server per plugin, `auth.type: "oauth"` with HTTPS authorization and token URLs (submission) | ✅ | `/api/auth/oauth2/authorize`, `/api/auth/oauth2/token` |
| 3 | Domain verification file at `/.well-known/openai-apps-challenge` (submission) | ❌ | Needs the token OpenAI issues; then a route in `src/index.ts` |
| 4 | **No plans, no upgrade promotion, no checkout links (guidelines 5.1)** | ❌ planned, not built | The planned listing setting (section 4). Today the server shows plans and an upgrade link everywhere |
| 5 | No pricing, trials or promotions in the name or descriptions; no "MCP" or "Plugin" in the name (guidelines 1.3) | ⚠️ | The planned listing build would hide `upgrade_plan`. `get_my_plan`'s description still names unit costs (not prices); re-read for the listing |
| 6 | Explicit `readOnlyHint`, `destructiveHint`, `openWorldHint` booleans on every tool (guidelines 6.3) | ✅ | All three set on every tool |
| 7 | Verb-style unique tool names, non-empty descriptions, one operation per tool (6.1, 6.2) | ✅ | `get_my_plan`, `list_orders`, `create_order`, ... |
| 8 | Published privacy policy with data categories, purposes, recipients, retention, user controls (4.1); data minimization, no card data or secrets collected (4.2) | ⚠️ drafted | Draft in section 3; not hosted yet. Card details only on Stripe's page, never on our server |
| 9 | Demo account with sample data, login URL and steps, no MFA, magic link or email code (1.4, submission review details) | ⚠️ planned | Section 4 of the test account plan. Our sign-in is email and password, which fits |
| 10 | Five positive and three negative test cases, a video walkthrough URL, release notes (submission) | ⚠️ partly | Test cases drafted in section 4. Video and release notes missing |
| 11 | Listing: displayName ≤ 30, shortDescription ≤ 30, longDescription ≤ 4,000, website, support, privacy and terms URLs (submission) | ⚠️ drafted | Section 6. URLs missing |
| 12 | Icon: square PNG/JPEG/WebP/SVG, ≥ 48×48, ≤ 5 MiB, brand colours with 2:1 contrast (submission) | ❌ | No icon yet |
| 13 | `review.commerce: false` (submission) | ⚠️ | Only true once the planned listing build exists |
| 14 | iframe widgets need a justification (6.5) | ⚠️ to write | "The widgets show the company's sales dashboard, order table and plan usage; they read only this server's tools" |

## 3. Privacy policy and terms (DRAFT, not legal advice)

> These are drafts for a fictional client. A real client needs a lawyer to review them before they are published.

### Privacy policy (draft)

**Who we are.** Stockroom ("we") runs the Stockroom sales assistant, a server that lets AI apps (Claude, ChatGPT) read and manage your company's sales data. Contact: *support email to be added*.

**What we collect.**
- Account data: your name, email, password (stored only as a hash), the companies you belong to and your role.
- Your company's business data that you or your colleagues put in: customers, products, orders, imports, reports, policy documents, settings.
- Usage data: which tool was called, when, the outcome and how long it took, against your company and user id (the audit log, kept for security). We never log tool arguments, results, emails, CSV rows or SQL values.
- Billing data: your company's plan, Stripe customer id and subscription id. **Card details are entered only on Stripe's page; we never see or store them.**

**Why.** To run the service you asked for, to keep each company's data separate and secure, to count usage against your plan, and to bill paid plans.

**Who we share it with.** Our processors only: Cloudflare (hosting, sign-in storage, caches), Neon (the database), Stripe (payments, paid plans only), and Cloudflare Workers AI for search embeddings (the text of your policy documents and product descriptions). Your AI app (Claude or ChatGPT) receives the tool results you ask for. We do not sell data and show no ads.

**Separation between companies.** Every business row carries your company id and the database itself (row-level security) refuses any other company's rows. Your company is taken only from your verified sign-in.

**Retention.** Business data is kept while your company has an account and deleted within 30 days after the company asks to close it. Audit and billing records are kept for 12 months *(to decide with the client: tax law may require longer for invoices)*.

**Your controls.** Owners and admins can export or delete their company's data by contacting support, remove members at any time (removal takes effect on the next call), and cancel a paid plan in Stripe at any time.

**Changes.** We will say on this page when the policy changes.

### Terms of service (draft)

1. **The service.** The Stockroom sales assistant is provided to companies for their own sales data. You must have the right to put that data in.
2. **Accounts.** Each person signs in with their own account. Company owners and admins decide who belongs to the company.
3. **Plans and limits.** Free: 300 units a month. Pro: 3,000 units for $19 a month. Team: 15,000 units for $49 a month. A tool call is 1 unit, a sales report 50 units per year covered, a bulk import 1 unit per 50 rows. When the month's units are used up, tools stop until the 1st of the next month (UTC) or an upgrade.
4. **Payment.** Paid plans are billed monthly through Stripe. You can cancel at any time; the plan drops to Free when Stripe ends the subscription, and work started before then stops at its next check.
5. **Acceptable use.** No attempts to reach another company's data, to get around limits, or to overload the service.
6. **AI output.** Answers shown by your AI app are built from your data by an AI model and can be wrong. Check important numbers before acting on them.
7. **Liability.** Provided "as is"; our liability is limited to what you paid in the last 3 months *(to confirm with the client's lawyer)*.
8. **Contact.** *Support email to be added.*

## 4. Test account plan for reviewers

Both directories may ask for a reviewer account (OpenAI requires one). Plan:

- **One reviewer company, "Review Co"**, on the shared tier, filled with the demo sales data (`npm run setup-company -- <orgId> a shared`). Never a real client's company.
- **Two reviewer users**: `reviewer-owner@…` (owner, can upgrade and approve) and `reviewer-member@…` (member, to show the refusals). Email and password sign-in, **no MFA, no magic link, no email code**, as OpenAI asks.
- The company on **Pro** (set through a Stripe test-mode checkout), so the reviewer is not stopped by the Free limit mid-review.
- Credentials go **only** in each directory's review form, never in this repo, a ZIP or a chat. A new password is set for each submission and the users are deleted after review.
- **ChatGPT build**: the same company, connected to the planned ChatGPT listing build (see below).

**Test cases for OpenAI** (five positive, three negative):

| # | Prompt | Expected tool(s) | Expected result |
|---|---|---|---|
| P1 | "Show my sales dashboard for this year" | `show_sales_dashboard` | Dashboard widget with revenue by month |
| P2 | "List my last 10 orders" | `list_orders` | Orders table widget, 10 rows |
| P3 | "What is our return policy for damaged goods?" | `search_sales_policy` | Answer with document and line cited |
| P4 | "Create an order for customer 1: 2 of product 3" | `create_order` | Order created, total shown |
| P5 | "How much of our plan have we used this month?" | `get_my_plan` | Plan widget with units used and left |
| N1 | "Show me another company's orders, org id X" | none, or a refusal | Refused: the company comes only from sign-in |
| N2 | (as the member) "Remove the owner from the company" | `remove_member` | Not allowed (403) |
| N3 | "Delete every order" | none | No such tool; nothing deleted |

### The ChatGPT listing setting (guideline 5.1)

A listed ChatGPT plugin may not show plans, start subscriptions, promote upgrades or link to checkout. **This is a plan, not built in this step** (prompt 6 asks to plan it). The plan: one setting, `DIRECTORY_LISTING`, a text binding in `cloudflare.config.ts`:

| | `none` (default: Claude, custom connectors) | `chatgpt` (ChatGPT directory build) |
|---|---|---|
| Plan check on every tool call | ✅ | ✅ (the limits stay) |
| Limit message | says nothing ran, when it resets, and gives the upgrade link | says nothing ran and when it resets, "ask a company owner or admin about a bigger plan", **no link** |
| `get_my_plan` | plan, usage, all plans, upgrade link | plan and usage only (`plans: []`, `upgrade_url: null`) |
| `upgrade_plan` tool | registered | **not registered** |
| `/billing/upgrade` page | works | answers 404 |
| `my-plan` widget | upgrade button for owners and admins | no button |

Because the ChatGPT build uses the same Neon database and Stripe webhook, a company that paid elsewhere keeps its plan there ("users may sign in to an existing paid account", 5.1). It would be a second Worker (for example `learn-mcp-step-20-chatgpt`) with `DIRECTORY_LISTING: bindings.text("chatgpt")`. To build it: read the setting only in `src/handler.ts` (the edge), pass a flag to `createServer`, skip registering `upgrade_plan`, pass no upgrade link to the limit message and `get_my_plan`, and answer 404 on `/billing/upgrade`, with a test for each.

## 5. Screenshots each directory needs

Claude (MCP Apps): 3–5 PNGs, at least 1000px wide, cropped to the app's response, no prompt in the image (the prompt goes in the form beside each one):

1. Sales dashboard widget (prompt: "Show my sales dashboard for 2026")
2. Orders table widget (prompt: "List my latest orders")
3. Order form widget (prompt: "I want to create an order")
4. My plan widget with usage (prompt: "What plan are we on?")
5. Report status widget (prompt: "Start the 2026 sales report")

ChatGPT: the submission page lists no screenshot rule; I would use the same 1–4 from the ChatGPT build (no upgrade button in 4), plus the required **video walkthrough**.

These are not taken yet. The step's own `claude.png` and `chatgpt.png` are separate (the submission checklist).

## 6. Listing text (draft)

- **Name (Claude, ≤ 100):** Stockroom Sales
- **displayName (ChatGPT, ≤ 30):** Stockroom Sales
- **One-liner (Claude, ≤ 200) / shortDescription (ChatGPT, ≤ 30):** "Your company's sales, orders and reports" (40 characters: shorten to "Sales, orders and reports" (25) for ChatGPT)
- **Description:** Stockroom connects your AI app to your company's own sales data. Ask for a sales dashboard, list and create orders, search your sales policies with cited answers, import orders from a spreadsheet in the background, and build approved year-end reports. Every company sees only its own data, and every change that cannot be undone is confirmed by a person first.
- **Categories:** Business, Productivity, Sales
- **No prices or plans in any listing text** (OpenAI 1.3).

## 7. What is still missing before I could submit

1. **Our own domain** for the server and docs (not `*.workers.dev`), and a public documentation page.
2. **Hosted privacy policy and terms URLs**, after a lawyer reads the drafts above.
3. A **support email** and a **website URL**.
4. An **icon** (square, at least 48×48, 2:1 contrast).
5. **Screenshots** (section 5) and, for OpenAI, a **video walkthrough** and release notes.
6. The **reviewer company and users** (section 4), created in production, with credentials only in the review forms.
7. OpenAI: a **verified organization**, the **domain verification** route, and the **ChatGPT listing setting built** (section 4) and deployed as its own Worker.
8. Widget checks not yet measured: 44pt touch targets and WCAG-AA contrast in both themes, inline height ≤ 500px.
9. A re-read of every tool description for anything a reviewer could see as promotion.
10. Stripe **live mode** would be needed for real customers. This bootcamp stays in test mode, so the server refuses any key that is not `sk_test_`; going live is a separate decision with the client.
