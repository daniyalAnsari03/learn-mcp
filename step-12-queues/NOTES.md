# Step 12 – Background Work with Queues

**Live /mcp URL:** https://learn-mcp-step-12.daniyal-fde2.workers.dev/mcp

Done when: an admin can paste a CSV of orders, get an import ID back at once, and get_import_status later shows the good rows imported and every bad row with its line number and reason, and the tests prove that a batch delivered twice makes no second order, an import never writes into another company, and removing or demoting the user mid-import stops the remaining batches.

## New Cloudflare account and new Neon project (my decision)
- My first Cloudflare account was at 10 of 10 Hyperdrive configs and my first Neon project at 10 of 10 branches. No step is graded yet, so I delete nothing.
- So from step 12 on I use a **second free Cloudflare account** (workers.dev subdomain `daniyal-fde2`) and a **second Neon project** `learn-mcp-step-12` (AWS Singapore, Free plan, no payment details), with branches `step-12` (deployed) and `step-12-dev` (dev and tests). This is the way `docs/costs-and-cleanup.md` suggests, one step earlier than it says.
- Steps 01 to 11 stay live on the first account and the first Neon project.
- Resources on the new account: Worker `learn-mcp-step-12`, D1 `learn-mcp-step-12-auth` (auth migrations applied remotely), KV `learn-mcp-step-12-cache`, queues `learn-mcp-step-12-order-imports` and `learn-mcp-step-12-order-imports-dlq`, Hyperdrive `learn-mcp-step-12-shared` (branch step-12, database neondb) and `learn-mcp-step-12-enterprise` (branch step-12, database enterprise). Both Hyperdrive configs log in as `stockroom_worker` (NOBYPASSRLS) with caching **disabled**: Wrangler first created them with caching on, so I updated both and checked with `wrangler hyperdrive get`.
- Neon: 12 migrations on `neondb` and `enterprise` (step-12) and on `step-12-dev`; `stockroom_worker` created on both branches.
- Left over on the OLD account (made before the plan changed, not deleted, nothing uses them): D1 `learn-mcp-step-12-auth`, KV `learn-mcp-step-12-cache`, the two step-12 queues, and a database `step12dev` on the old project's step-10 branch.

## How the import works (my plan, in plain words)
- **Producer and consumer.** The tool `bulk_import_orders` is the producer: it puts messages on the queue. The same Worker's `queue()` handler is the consumer: Cloudflare hands it the messages later, in batches.
- **Batches.** The tool splits the CSV into messages of 50 rows. The consumer gets up to 10 messages at once (or whatever came in 5 seconds), so one call writes up to 500 rows with few database trips.
- **At-least-once delivery.** A message can arrive twice, so every write must be safe to repeat.
- **Retries and the dead-letter queue (DLQ).** A message that fails with a temporary error (Neon or D1 unreachable) is retried after 30, 60, 120 ... seconds, up to 3 more times. Then it goes to the DLQ instead of being lost. The DLQ has its own consumer that marks that batch's rows as failed ("gave_up"), so the import still finishes.
- **Message shape.** `{ kind, v, envelope: { orgId, userId, requestId }, import_id, batch, rows: [{ line, order_date, customer_id, product_id, quantity }] }`. The company is only in the envelope, set from the verified token. The CSV has no company column; a header with one is refused.
- **Idempotent consumer.** Each row is recorded in `import_rows` with the key (company, import ID, line number). The order made from a row has an ID worked out from the import ID and line number (`SO-I` + hash), so a retry gets the same ID. The order and its `import_rows` row are written in the same transaction, so either both exist or neither. A repeated batch finds its rows already recorded and skips them.
- **Queue or Workflow?** Importing 1,000 independent rows is many small pieces of work: a Queue fits. A Workflow (step 13) fits one job with ordered steps and waits.

## What I built
- **Migration 0012**: tables `imports` (one row per import: status queued/running/finished/refused/failed, totals, who started it) and `import_rows` (one row per CSV line: imported with its order ID, or failed with a code and reason). Forced row-level security on both, like every business table. The server may SELECT, INSERT and UPDATE `imports`, and SELECT and INSERT `import_rows`; no DELETE, no TRUNCATE.
- **`bulk_import_orders`** (admins only, counted by the step 11 rate limit). It checks the header and the limits (at most 1,000 rows, 100,000 characters, 200 characters per line), records the import, sends all batches in ONE `sendBatch` call (all or nothing), and answers at once with the import ID. If sending fails, the import is marked failed with a clear reason. Annotations: not read-only, not destructive, not idempotent (the same file twice imports twice).
- **The consumer** (`src/import-queue.ts` is the Cloudflare edge, `src/imports.ts` is plain TypeScript). For every message it: checks the message against a Zod schema; re-reads in D1 that the user who started the import is **still a member and still an admin** of that company (if not, it marks the import refused with a reason and writes nothing); finds the company's tier and opens the transaction through the step 7 tenant router (`forTenant`, so row-level security applies); locks the import row (`FOR UPDATE`, so two batches of one import are written one after the other); checks that the import belongs to that company and that user; validates each row; writes good rows with the existing `createOrder` logic, each in its own savepoint; and records bad rows with a reason.
- **What retries and what does not.** Retry (the message comes back later): Neon, Hyperdrive or D1 unreachable, timeouts, anything unexpected. No retry (acked, because trying again cannot help): a message that fails the schema, an import that is not this company's and user's, a refused import, and bad rows (recorded as failed). Row reasons never repeat the cell's text, because a CSV cell is untrusted data that the model reads.
- **`get_import_status`** (read-only): rows imported, rows failed, rows still waiting, finished or not, the reason if it stopped, failures counted per reason, and only the first 10 failed rows, so the answer stays small. Only the caller's own imports (company AND user); another company's or a colleague's import ID gives the same "not found" as an ID that does not exist. Leave the ID out for the latest import.
- **Queue settings** (`wrangler.jsonc`): batch size 10, batch timeout 5 s, 3 retries, retry delay 30 s, DLQ `learn-mcp-step-12-order-imports-dlq`, at most 2 consumers at once (so a big import does not open too many Neon connections). The step number is in the queue names, so step 13, which copies this config, can never take step 12's messages.
- Logs start with `org:<orgId>:req:<requestId>:` and hold no row values.
- A sample file to try: `samples/orders-sample.csv` (12 rows: 7 good, 5 bad on purpose).

## Tenant isolation
- The company comes only from the verified token, then from the message's envelope. No tool takes a company or user ID; extra `org_id` / `user_id` arguments are ignored (tested).
- The consumer writes only inside a transaction for the envelope's company, with row-level security forced.
- Tested: company A's import with company B's customer and product IDs fails those rows with the same words as IDs that do not exist, and B gets no new order.
- Tested: a forged message (B's admin in the envelope with A's import ID, or company B with A's user) writes nothing in either company, and A's import still works after.
- The cross-tenant data matrix now covers `imports` and `import_rows` (read, write, move, delete as company A) and `get_import_status`.

## Tests
- Full run: **16 files, 192 tests, all passed** (`npm test`). Typecheck passed.
- New `test/imports.test.ts` (18 tests): CSV header, limits and row checks; batches of 50 with the same envelope; order IDs that stay the same on retry; end to end through `/mcp` and the real local queue (6 rows: 3 imported, 3 failed with line and reason); a bad header and an oversized file refused; members cannot import; **the same batch delivered 4 times (2 of them at once) makes no second order**; isolation (above); a malformed message is dropped; **the user removed after batch 1: batches 2 and 3 are refused and write nothing**; **the user demoted to member mid-import: the rest is refused**; a temporary error is retried (and the log line has the company prefix and only the error code); the DLQ marks a dead batch's rows failed, so the import finishes.
- Updated tests: the tool lists and annotations, the migration list (0012), and the RLS matrix (two new tables and the two new tools).

## Deploy
- Deployed `learn-mcp-step-12` on the new account (version 96b9af14). Producer for the order-imports queue, consumer for it and for its DLQ.
- Smoke check: `/mcp` without a token answers 401 with the `WWW-Authenticate` header pointing at `/.well-known/oauth-protected-resource/mcp`, and the OAuth metadata names `https://learn-mcp-step-12.daniyal-fde2.workers.dev/api/auth`.

## Tested in Claude and ChatGPT (7 Dec 2026, PKT)
- I signed up again on the step 12 server (new account, new sign-in database) as "Daniyal's company", which got the demo data with `npm run setup-company`.
- **Claude:** I pasted `samples/orders-sample.csv` and asked for a background import. Claude called `bulk_import_orders` (import `IMP-524F0F8197F7`, 12 rows, 1 batch), then `get_import_status`: finished, **7 imported, 5 failed**, each failed row with its line and reason: line 8 date does not exist (30 Feb), line 9 customer 999 not in my company, line 10 product 77 not in my company, line 11 quantity 0, line 12 date in the future (claude.png). The database shows the same: the import is `finished`, 7 new `SO-I…` orders in my company only, 5 failed rows.
- **ChatGPT:** a second account, "dins daniyal's company" (demo data with `npm run setup-company`, company B policies). I pasted the same CSV; ChatGPT first asked me to confirm (prices, duplicates on a second import), and after my "hn kro" it called `bulk_import_orders` (import `IMP-B7A1A18B4427`) and `get_import_status`: finished, **7 saved, 5 failed**, with the same lines 8 to 12 and reasons (chatgpt.png).
- **Isolation, checked in the database after both tests:** each import belongs only to its own company: `IMP-524F0F8197F7` and its 7 orders and 12 row results are in Daniyal's company only, `IMP-B7A1A18B4427` and its 7 orders and 12 row results are in dins daniyal's company only. Both companies have the same customer and product ids (the same demo data), and each import still wrote only into the company in its own envelope.

## Looking ahead: file uploads
Today the CSV travels as text inside the tool call, so it passes through the model's context; that is why the limit is 1,000 rows. When clients support MCP's File Uploads extension, `bulk_import_orders` would instead give the client a pre-signed upload URL for Cloudflare R2 under a key like `org:<orgId>:imports:<importId>.csv`, the client would send the file there directly, and the tool would only take the import ID. The consumer would read the rows from R2 in batches; the envelope, the re-check and the idempotent writes stay the same.

## What I changed or refused
- **Changed: a new Cloudflare account and a new Neon project from step 12** (see above), instead of deleting resources of steps that are not graded yet.
- **Changed: bulk import is for company admins only.** A member can still create one order with `create_order`, but importing hundreds of orders at once is a bigger action, so only an admin may start it, and the consumer checks admin rights again before every batch.
- **Kept: today's catalog price.** Imported orders use today's list price, like `create_order`, because the price is never a tool input. Real historical prices would need their own rule.
- **Kept: one CSV row = one order with one product.** Simpler batches: a multi-line order can never be split across two messages.
- **Fixed: Hyperdrive caching.** Wrangler made the new configs with caching on; I turned it off on both before deploying.

## Reflection
- Learned: a queue lets my tool answer in a second and do the heavy work later, but a message can arrive twice, so every write needs a key that makes a repeat do nothing.
- Hard: making sure a removed or demoted user's import stops halfway. I solved it by checking membership again before every batch, not just when the import starts.
- Next: on my own I will read how Cloudflare Workflows run steps with waits and retries, for step 13.
