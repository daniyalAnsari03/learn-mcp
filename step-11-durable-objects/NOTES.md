# Step 11 – Per-User State with Durable Objects

**Live /mcp URL:** https://learn-mcp-step-11.daniyal-fde.workers.dev/mcp

Done when: a signed-in user can build a draft order over several messages, submit it once as a real order (a retry never makes a second order), the 21st write call in one minute is refused with a clear "try again in N seconds" error, and the tests prove that two companies' users never share a Durable Object.

## What I built
- **`UserState` Durable Object** (SQLite-backed, migration `v1` `new_sqlite_classes` in `wrangler.jsonc`, binding `USER_STATE`). There is one object per signed-in user, named `org:<orgId>:user:<userId>` with the step 7 helper `tenantObjectName()`, from the tenant context that comes from the verified token (`src/user-state-do.ts`, `userStateFor`).
- **Plain TypeScript logic** in `src/user-state.ts` (rate limit, draft, reserve/finish submit, alarm). The Durable Object class is only a thin edge that calls these functions with `ctx.storage` and `Date.now()`. Neon lookups for the draft are in `src/drafts.ts`.
- **New tools:** `add_to_draft` (set the customer, add quantities, remove products), `view_draft` (read-only, with names, today's prices, problems and expiry time), `clear_draft` (destructive, idempotent) and `submit_draft` (saves with the existing `createOrder` logic in one transaction, then clears the draft).
- **Idempotent submit, without a migration.** The first submit reserves an order id for the draft (`SO-D…`) and stores it in the Durable Object. The order is saved with that id. A retry uses the same id: if the order already exists it is returned (`already_submitted: true`) and no second order is made. Two submits at the same moment hit the same primary key; the second one reads the saved order back. The draft is cleared only after the order is saved. Changing the draft resets the reserved id, because a changed draft is a new order.
- **Rate limit:** at most 20 write-tool calls per user in any rolling 60 seconds. It is checked at the start of every write tool (the 6 old ones and the 3 new draft write tools), before anything else runs. When the limit is hit, the error says when to try again (seconds and the exact time) and that retrying sooner will not work. Refused calls are not counted, so hammering does not push the time further away. If the object cannot be reached, the write is refused (fail closed).
- **Alarm:** every change to the draft sets the alarm to 24 hours after that change. When it fires, a draft untouched for 24 hours is deleted; otherwise the alarm is set again for the draft's real expiry.
- `/mcp` stays stateless (`createMcpHandler`, a fresh server per request). The Durable Object is not an MCP session (the old `McpAgent` pattern): it is the user's own app state.

## Tenant isolation
- The object's name comes only from the verified company and user (`org:<orgId>:user:<userId>`). No tool takes a company or user id, and extra `org_id` / `user_id` arguments are ignored (tested).
- The same user id in two companies gets two different objects: a draft in company A is not visible or clearable in company B (tested).
- The draft view reads names and prices only with `org_id = $1` under row-level security. Another company's ids show as "not found", with the same words as ids that do not exist.
- One user's rate limit never affects another user, even in the same company (tested).
- The cross-tenant suite and the RLS end-to-end matrix still pass, and the 4 new tools were added to the matrix.

## Tests
- Full run: **15 files, 174 tests, all passed** (`npm test`). Typecheck (`wrangler types && tsc`, widgets too) passed.
- New `test/user-state.test.ts` (17 tests):
  - naming: the same user id in two companies gets different objects and never shares a draft; tool input ids are ignored;
  - draft flow: add, merge, remove, view, then submit one order, after which the draft is empty;
  - an empty draft, a draft with no customer or with an unknown product is refused, and the draft is kept;
  - idempotent submit: a retry after "saved but not cleared" returns the same order with no second order; two simultaneous submits make exactly one order;
  - rate limit: **25 truly simultaneous calls (`Promise.all`) to one object, exactly 20 allowed**; 25 simultaneous `clear_draft` calls through `/mcp`, 20 run and 5 get the retry error; old write tools are limited too; read tools still work; the sliding window is checked with fixed times;
  - alarm: it is set to 24 h after each change; running the alarm clears a draft that is 25 h old and keeps a fresh one.
- Each test uses its own new user, because tests that share a user share an object.

## Tested in Claude and ChatGPT (7 Dec 2026, PKT)
- Two accounts, two companies on the shared tier (each seeded with `setup-company`): "Daniyal's company" in Claude, "dins daniyal's company" in ChatGPT.
- **Claude:** the draft was started (Ayesha Traders, Basmati Rice 5kg × 3), Sugar 1kg × 10 was added in the next message (total 6420), it was submitted as order `SO-DE956A14BE`, `get_order` showed it, and the draft was empty after (claude-1 to claude-4, claude.png). Rate limit: Claude ran the 25 calls one after another (about 3 s apart), so the first call had left the 60 s window by call 21. Call 22 was refused with "Rate limit reached … Try again in 1 second(s) … Retrying sooner will not work", and the retry after that worked (claude-5-rate-limit.png).
- **ChatGPT:** the draft started EMPTY (it did not see Claude's draft: another company, another object), then the same flow made order `SO-DF0012BC38`, total 6420, and the draft was empty after (chatgpt-1 to chatgpt-4, chatgpt.png). Rate limit: ChatGPT ran the calls faster: calls 1 to 20 were added, and calls 21 to 25 were refused, each saying to try again in 44 to 46 seconds (chatgpt-5-rate-limit.png). ChatGPT labels the error "INVALID_ARGUMENT"; the text is the server's.
- I checked the database: each company has exactly one draft order (`SO-D…`), and only in its own company.
- Order date: the server uses today's date in UTC (rule from step 6), so an order submitted at 3:45 am PKT on 7 Dec got 2026-12-06. Claude pointed this out.

## Changes from the README / my decisions
- **No new Neon branch.** The Neon free plan is at 10 of 10 branches, so step 11 uses new databases on the step-10 branch: `step11` (shared tier), `step11_enterprise` (dedicated tier, migrated, not used yet) and `step11dev` (dev). All have the 11 migrations and the `stockroom_worker` role (NOBYPASSRLS). **Do not delete Neon branch step-10 until step 11 is graded.**
- **Hyperdrive limit.** Only `learn-mcp-step-11-shared` (caching off, `stockroom_worker`, database `step11`) could be created: the account has 10 of 10 Hyperdrive configs. The dedicated binding `HYPERDRIVE_TENANT_ENTERPRISE` temporarily points at `learn-mcp-step-10-enterprise` (the same schema). No step 11 company is on the dedicated tier unless I run `setup-company ... dedicated`.
- New resources: Worker `learn-mcp-step-11`, D1 `learn-mcp-step-11-auth` (auth migrations applied remotely), KV `learn-mcp-step-11-cache`, Durable Object class `UserState`.
- `createOrder` got one optional parameter (the order id), so `submit_draft` uses exactly the same order logic as `create_order`.
- `add_to_draft` also takes `remove_product_ids`, so a wrong product can be removed without clearing the whole draft.

## What I changed or refused
- **Order date stays UTC (my decision).** Claude noticed that my order made at 3:45 am PKT on 7 Dec got the date 6 Dec. I kept the step 6 rule (the server's "today" is UTC) because one clear rule is easier to test and every company gets the same behaviour. A per-company timezone in the company settings would be the right fix for real customers, so I note it for later instead of changing it in this step.
- **Accepted: new databases instead of a new Neon branch.** My Neon project was at 10 of 10 branches and I do not delete a branch before its step is graded, so step 11 uses new databases (`step11`, `step11_enterprise`, `step11dev`) on the step-10 branch. Every database still has its own data, the same migrations and the same `stockroom_worker` role without BYPASSRLS.
- **Accepted for now: the enterprise binding borrows step 10's Hyperdrive.** My account was at 10 of 10 Hyperdrive configs. No step 11 company is on the dedicated tier, and the schema is the same, so this changes nothing for my two test companies. When a graded step's config is deleted, I will create `learn-mcp-step-11-enterprise` for `step11_enterprise`.
- **Accepted: idempotent submit without a migration.** Instead of a new table, the draft keeps one reserved order id, so a retry finds the saved order. It is simpler, and the primary key already stops a second order.
- **Accepted: the rate-limit test with real clients.** In Claude, call 21 passed because the calls were about 3 seconds apart and the first one had left the 60-second window; in ChatGPT, calls 21 to 25 were refused. I kept the limit as a sliding window (any 60 seconds), and the exact "20 of 25 at the same moment" proof is the unit test with `Promise.all`.

## Reflection
- Learned: a Durable Object is one named object for each user, and it handles that user's calls one by one, so my draft and my rate-limit count are always exact. My /mcp server still keeps nothing in memory; the object name comes only from my verified company and user.
- Hard: two things. First, making submit safe to retry, which I solved by keeping one order id per draft. Second, understanding why Claude let call 21 through while ChatGPT stopped it; the answer was the 60-second sliding window and how fast each client sends calls.
- Next: on my own I will read how Cloudflare Queues deliver messages at least once, so in step 12 every background job carries the company and user and is safe to run twice.
