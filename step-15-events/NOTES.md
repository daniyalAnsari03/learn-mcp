# Step 15 – Events

**Live /mcp URL:** https://learn-mcp-step-15.daniyal-fde2.workers.dev/mcp

Done when: creating an order writes an order.created event in the same transaction, a month that reaches the company's sales target writes one sales.threshold_reached event, a client can get the events by polling, by a checked and signed webhook, or with the list_recent_events tool, and the tests prove that company B never receives company A's events and that a duplicate delivery reaches a webhook only once.

## Accounts and resources (same second account and Neon project as steps 12 to 14)
- Cloudflare (`daniyal-fde2`): Worker `learn-mcp-step-15`, D1 `learn-mcp-step-15-auth` (auth migrations applied), KV `learn-mcp-step-15-cache`, queues `learn-mcp-step-15-order-imports` (+ `-dlq`) and the new `learn-mcp-step-15-events` (+ `-dlq`), Hyperdrive `learn-mcp-step-15-shared` and `learn-mcp-step-15-enterprise` (branch step-15, role `stockroom_worker`, caching **disabled**, checked with `wrangler hyperdrive get`), Workflow `learn-mcp-step-15-sales-report`.
- Neon project `learn-mcp-step-12`: branches `step-15` (from `step-14`) and `step-15-dev` (from `step-14-dev`). Migration 0015 applied on `neondb`, `enterprise` and the dev branch.
- Hyperdrive on the second account: 8 of 10 used. Neon branches in the project: 9 of 10.
- `compatibility_date` is 2026-12-06: the pinned Wrangler's runtime does not accept a newer date yet.

## Client support (checked on the client support matrix)
- **Claude (claude.ai, Desktop):** no Events support listed. The rest of the server works, and `list_recent_events` is the fallback.
- **ChatGPT:** webhook delivery only. This server offers webhook mode (`events/subscribe`), and `list_recent_events` as the fallback.

## The plan in plain words
- **Two events, small payloads.** `order.created`: order id, date, total, customer name, number of lines. `sales.threshold_reached`: month, total, target, currency. Ids and totals only. No email, phone or address. The payload is data, never an instruction.
- **Transactional outbox.** `createOrder` writes the event into `events_outbox` in the same transaction as the order. If the order rolls back, no event. If the order commits, the event is saved even if publishing fails later.
- **Queue.** After the commit, the tool puts a small "drain" message (only the tenant envelope) on `learn-mcp-step-15-events` and answers straight away. A slow webhook never blocks `create_order`. The consumer reads the company's unpublished events and sends them. If the queue send fails, the event waits in the outbox, and the company's next drain picks it up.
- **Three delivery ways:**
  - *Poll*, `events/poll`, reads the outbox with a cursor.
  - *Webhook*, `events/subscribe`, is the one ChatGPT supports.
  - *Push*, `events/stream`, is refused with Unsupported. It needs a request kept open for the whole subscription, and this is a stateless Worker.
- **Duplicates.** Every event has an `eventId`. Each subscriber's Durable Object keeps a ledger of (event, subscription). A second copy of the same message is skipped, so a webhook gets the event once.
- **Threshold once a month.** A UNIQUE key (company, event name, month) allows one threshold event per month. A per-company transaction lock makes two orders saved at the same moment check one after the other, so they cannot both miss the crossing.

## Where subscriptions live: per user, or one object per company?
- **I chose per user**, in the step 11 `UserState` object (`org:<orgId>:user:<userId>`).
  - The spec keys a webhook subscription by (user, url, event), so the user's own object is its natural home.
  - Its name comes from the verified token, so one user can never see or change another user's subscriptions or webhook secrets.
- **The cost:** a company-wide event (`sales.threshold_reached`) has to find every subscribed user. The consumer reads the company's **current** members from D1 and asks each member's object. That also gives *authority at run time*: a removed member gets nothing from the next event on.
- **One object per company** would be one place to fan out. But it would hold every member's subscriptions and secrets together, and every subscribe and every delivery would queue behind that one object.
- **The "last threshold sent"** lives in Neon as the UNIQUE key, not in a Durable Object. Two orders in different requests must agree on it inside the same transaction as the order.

## Webhook safety (we check, not the platform)
- **URL check:** https only, port 443, no user:password, no IP address, no local or internal names.
- **DNS check:** the name is looked up with DNS over HTTPS. If any address is private, loopback, link-local, CGNAT, documentation or multicast, the URL is refused. This runs at subscribe time and again before every send.
- **Redirects:** never followed. Every call has a 5 second time limit.
- **Verification handshake:** before the first event, the endpoint must echo a signed random challenge, so nobody can point our server at someone else's URL.
- **Signing:** Standard Webhooks headers (`webhook-id`, `webhook-timestamp`, `webhook-signature: v1,<HMAC-SHA256>`) with the subscriber's own `whsec_` secret.
- **Limit:** a Worker cannot pin the address it checked, so DNS rebinding is reduced, not fully stopped.

## Event → task or widget (example flow)
1. A manager's orders take December past the target. `sales.threshold_reached` arrives by webhook, or shows in `list_recent_events`.
2. The event description and the fallback tool's text tell the model the next step: offer `generate_sales_report` for that year.
3. The model offers it, and the user says yes. `generate_sales_report` runs as a task (step 14) and shows the TaskStatus widget, with progress and then the totals.
4. For `order.created`, the model can call `get_order` with the order id in the payload.

## Tenant isolation
- No events method or tool takes a company or user id. Event `arguments` must be empty, and anything else is refused.
- **Poll and the fallback tool:** they read the outbox through `forTenant` with row-level security on `events_outbox`, plus `org_id = $1` in every query.
- **Webhooks:**
  - The queue message carries only the tenant envelope.
  - The consumer reads that company's events under row-level security, and lists only that company's members.
  - It asks only their objects, named `org:<orgId>:user:<userId>`.
- The cross-tenant data matrix now covers `events_outbox`, `list_recent_events` and `events/poll`.
- **Known limit:** the poll cursor is a global sequence number, so a gap between two of my cursors shows that other companies wrote events in between. It reveals no data. It could be closed later with an encrypted cursor.

## Tests
- Full run before the review: **19 files, 228 tests, all passed** (`npm test`). Typecheck passed.
- **After the review fixes (7 Dec): 238 tests, 10 of them new.** In the full run 234 passed and 4 stopped at their time limit: the test database answered in about 290 ms per query that day, and the run took 71 minutes. Run again on their own, all 4 passed. For the 2 import tests (removed or demoted mid-import) that took a temporary 10-minute limit, because each 50-row batch needs a few hundred queries. The import code did not change in this round.
- New `test/events.test.ts`, **14 tests, all passed**:
  - URL, IP-range and secret checks;
  - the Standard Webhooks signing example;
  - subscribe is an upsert, with a limit of 10;
  - the ledger skips a duplicate and allows a retry after a failure;
  - `events/list`, an unknown event (NotFound), and `events/stream` (Unsupported);
  - a refused order writes no event;
  - one threshold event per month;
  - **company B never sees company A's events, by poll or by the fallback tool**, and arguments that name a company are refused;
  - `events/subscribe` refuses http, an IP address, a private address after DNS, a bad secret, and an endpoint that fails the handshake;
  - **A's webhook gets A's event once and correctly signed; delivered again it is skipped; B's webhook gets nothing**;
  - **a removed member's webhook gets no more events**;
  - a failing webhook keeps the event unpublished and is retried, and the dead-letter consumer gives up only on old events, which stay pollable.
- Webhooks go to a fake receiver in the tests (`test/fake-internet.ts`), never to the internet.

## Deploy
- Deployed `learn-mcp-step-15` (version 2732929e; after the review fixes, version 39098f76), with the Workflow `learn-mcp-step-15-sales-report` and the queues bound (`wrangler queues info learn-mcp-step-15-events`: producer and consumer `learn-mcp-step-15`). `BETTER_AUTH_SECRET` is set.
- Smoke check: `/mcp` without a token answers 401 with a `WWW-Authenticate` header that points at `/.well-known/oauth-protected-resource/mcp`, and that document names `https://learn-mcp-step-15.daniyal-fde2.workers.dev/api/auth`.

## How to trigger each event and see it arrive
1. Connect the `/mcp` URL above. Sign up, then have Claude run `npm run setup-company -- <orgId> a` in step-15-events, which gives your company the demo data.
2. **order.created:** "Create an order for customer 1: 2 of product 1." Then "What happened recently?". `list_recent_events` shows the order.created event with the same order id.
3. **sales.threshold_reached:** "Set my monthly sales threshold to 1" (`update_company_settings`). Then create one more order and ask again: one sales.threshold_reached event for this month. A third order adds no second threshold event. The model should offer `generate_sales_report` for the year.
4. **Webhook (ChatGPT's mode):** ChatGPT subscribes with its own webhook URL when it supports it. To check by hand, a receiver must answer the verification challenge, so a plain request-bin URL is refused with -32027 on purpose.
5. **Isolation by hand:** sign up a second user in another company and ask "What happened recently?". It shows none of the first company's orders.

## Tested in Claude (claude.ai free account, its own company, 7 Dec 2026)
- Claude has no Events support, so the fallback tool `list_recent_events` was used. No webhook was used live.
- "Customer 1 ke liye order banao: product 1 ke 2 piece": order `SO-W9E565496B` (total 3180) was created. "Haal hi mein kya hua?" showed one **order.created** event with the same order id.
- "Meri monthly sales threshold 1 kar do", then a second order `SO-W1703E7448` (total 360). "Haal hi mein kya hua?" showed the new **order.created** event and one **sales.threshold_reached** event (December 2026, total 3540, target 1) (`claude.png`).
- In this first run the model explained the threshold event but did not offer `generate_sales_report` by itself. In the re-test below it did offer the report.
- **Re-test after the review fixes (version 39098f76):** a new order `SO-WD19367CCA` (total 1590). "Haal hi mein kya hua?" listed 4 events, newest first: the new order, the threshold event and the two earlier orders. None of the ChatGPT company's events (order `SO-W12B4565C4`) showed. This time Claude also offered the 2026 sales report (`claude-after-fixes.png`).
- **DB check (read-only):** `events_outbox` has exactly three rows for this company: two order.created events (one per order) and one sales.threshold_reached event. All three are published, and the ChatGPT company has none of them.

## Tested in ChatGPT (second account, its own company, 7 Dec 2026)
- ChatGPT did not subscribe a webhook in this test. It used the fallback tool `list_recent_events`.
- **Isolation:** after the Claude company's two orders and threshold event, "Haal hi mein kya hua?" in ChatGPT answered that the activity feed is **empty**. None of the Claude company's order ids or its threshold event showed (`chatgpt-empty.png`).
- "Customer 1 ke liye order banao: product 1 ka 1 piece": ChatGPT first asked me to confirm. After my "haan" it created order `SO-W12B4565C4` (total 1,590). "Haal hi mein kya hua?" then listed **only that order** and none of the Claude company's orders (`chatgpt.png`).
- **DB check (read-only):** `events_outbox` has one order.created event for this company (`SO-W12B4565C4`, published). The Claude company still has exactly its own three events. No event is in both companies.

## Reflection
- **What I learned:** an event must be saved in the same transaction as the order (an outbox). Then a failed send never loses an event, and a rolled-back order never sends a false one.
- **What was hard and how I got past it:** Claude has no Events, and ChatGPT only takes webhooks, so the live test could only use the `list_recent_events` fallback. The webhook safety (DNS check, handshake, signing, sending once) is proven by the automated tests with a fake receiver.
- **What I will learn next on my own:** how to make the poll cursor private to one company (for example an encrypted cursor), so its numbers do not show that other companies are busy.

## Second-AI review (ChatGPT, 7 Dec 2026) and what I did
I gave ChatGPT a zip of this step folder (without `.dev.vars`, `node_modules`, `.wrangler` and `dist`), checked every point against the code, and decided:

| Point | Decision |
| --- | --- |
| HIGH: two drains at the same time could mark an event published while the first send was still going (and then fail) | **Fixed.** The ledger keeps "sending" apart from "done". A drain that finds a send in progress counts it as *busy*, leaves the event unpublished and retries. Every claim has a token, so a worker whose claim timed out cannot finish the newer claim. |
| HIGH: retries ended after about 3.5 minutes but the dead-letter consumer only gave up on events older than 10 minutes, so events got stuck | **Fixed.** Each (event, subscription) counts its own tries and is given up after 4. The dead-letter consumer runs one last drain that gives up every failing delivery. Another drain is queued only when a page made progress. Given-up events stay pollable. |
| HIGH: DNS check separate from the real connection (DNS rebinding); the DNS lookup ran before the rate limit | **Rate limit moved first (fixed). Rebinding documented, not fixed:** a Worker cannot pin the address it checked, and controlled egress is not available to me here. The check still runs at subscribe time and before every send. |
| MEDIUM: webhook answers read in full | **Fixed.** A delivery cancels the answer unread; the handshake reads at most 2,000 bytes, and a broken answer fails it. |
| MEDIUM: `list_recent_events` with `after_cursor` returned the newest page and skipped older events | **Fixed.** With a cursor it pages forward, oldest first, with `has_more`. While testing this I found a second bug: `ORDER BY seq` sorted the text alias, so "9" came after "10". All outbox queries now order by the column. |
| MEDIUM: subscribe accepted `cursor` and `maxAgeMs` and ignored them; a new subscriber could get older waiting events | **Fixed.** A subscription stores its start cursor (now), so it never gets older events, and a refresh keeps it. A replay request is answered with `truncated: true` (catch up with `events/poll`). |
| MEDIUM: a late-committing event can be missed by poll; LOW: the global cursor shows other companies' activity | **My decision: documented, not fixed now.** The fix is a per-company counter (a schema change). No data leaks, only a count of activity, and the deadline is 13 Dec. |
| MEDIUM: webhook fan-out stops at 200 members | **Documented.** Enough for these companies; paging the members is a later change. |
| MEDIUM: a failed queue send leaves events waiting with no periodic recovery | **Documented.** The company's next drain picks them up, and polling always works. No cron on purpose: it would keep Neon awake. |
