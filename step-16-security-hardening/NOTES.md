# Step 16 – Security hardening

**Live /mcp URL:** https://learn-mcp-step-16.daniyal-fde2.workers.dev/mcp

Done when: _(Daniyal: write your own yes/no sentence here)_

> DRAFT by Claude, 7 Dec 2026. It lists only things that were checked. Read it, rewrite it in your own words, and add your Claude and ChatGPT results and your reflection.

## Accounts and resources (same second account and Neon project as steps 12 to 15)
- Cloudflare (`daniyal-fde2`):
  - Worker `learn-mcp-step-16`.
  - D1 `learn-mcp-step-16-auth`, with the auth migrations applied.
  - A new KV namespace.
  - Queues `learn-mcp-step-16-order-imports` and `learn-mcp-step-16-events`, each with a `-dlq`.
  - Workflow `learn-mcp-step-16-sales-report`.
  - Hyperdrive `learn-mcp-step-16-shared` and `learn-mcp-step-16-enterprise`, with caching **disabled** (checked with `wrangler hyperdrive get`).
  - New: a rate-limit binding `TOOL_CALLS`, 120 calls per 60 s.
  - Secrets `BETTER_AUTH_SECRET` and `CONFIRM_STATE_KEY`, set from `.dev.vars` and never printed.
- Neon project `learn-mcp-step-12`:
  - One new branch, `step-16`, from `step-15`.
  - There is **no** `step-16-dev` branch. Dev and tests use a separate database, `step16dev`, on the same branch.
  - Migration `0016_audit_log` is applied on `neondb`, `enterprise` and `step16dev`.
- Limits now: Neon project `learn-mcp-step-12` has 10 of 10 branches, and Hyperdrive on this account has 10 of 10. Nothing was deleted. Step 17 needs cleanup first, done by me in the Console.
- `compatibility_date` is 2026-12-06, because the pinned Wrangler does not accept a newer date.

## What changed (see SECURITY.md for the full risk → fix → test table)
- **Scopes per tool:** read tools need `stockroom:read` and write tools need `stockroom:write` (plus `mcp:tools` on every call). This uses the SDK's `requireScopes`. A missing scope gets HTTP 403 `insufficient_scope`. The role check (admin or member) still happens in our code, from the database.
- **Confirmations** for `remove_member`, `update_company_settings`, `update_company_playbook`, `add_policy_document` (only when it replaces), `clear_draft`, `bulk_import_orders`, `approve_report` and multi-year reports:
  - With elicitation, the person sees a form and types a word.
  - Without it, the tool takes two calls with a sealed `confirmation_token`.
  - It is sealed with `createRequestStateCodec` (HMAC, 5 minutes). The bind is `stockroom.confirm|orgId|userId`.
  - The token covers the tool and a hash of the arguments, and can be used once.
  - Step 14's `confirm_large` flag was removed.
- **Tool guard** (around every tool call):
  - a per-user call limit;
  - an `org_id`/`user_id`-style argument is refused out loud;
  - hidden control and bidi characters are removed;
  - a "data, not instructions" notice is added at the end;
  - one audit row is written.
- **Audit log** `audit_log`:
  - It records who, which tool, when, the outcome and the duration. It never stores arguments or personal data.
  - It has forced RLS, and the app may only insert and read.
  - Admins can read it with the new tool `list_audit_log`.
- Display names are cleaned at sign-up. Ids are capped at the Postgres integer limit.

## Tests (verified 7 Dec 2026)
- Typecheck passed.
- Full `npm test`: **258 tests in 20 files.** 256 passed in the full run (72 minutes). The other 2 then passed run on their own:
  - `search.test.ts` "two uploads at once": I updated it, because the second upload now must be confirmed before it replaces.
  - `imports.test.ts` "dead-letter consumer": it hit its 120 s limit only because the test database was slow. With a temporary 10-minute limit it passed, and I then put the limit back to 120 s. The import code did not change.
- New `test/security.test.ts`: **20 tests, all passed.** They cover wrong tokens, scopes, a foreign Origin, every confirmation refusal (wrong word, changed args, tampered, expired, other user, other company, replay, elicitation decline and tampered state), identity arguments, injected text, bad input, no secrets in logs or results, the audit log, and guard unit tests.
- Earlier tests changed on purpose (an identity argument is now refused instead of ignored): `isolation`, `orders`, `reports`, `user-state`, `tasks`, `auth`/`sales` (the new tool in the list), and `rls` (`list_audit_log` added to the cross-tenant matrix).

## Deploy (7 Dec 2026, version 84767e72)
Smoke check:
- `/mcp` without a token answers 401 with `scope="mcp:tools stockroom:read stockroom:write"`.
- The protected-resource and auth-server metadata list the new scopes.
- A foreign Origin is refused with 403 in the tests. Live, a request with no token gets 401 first.

## Tested in Claude
_(Daniyal: your results here. Prompts are in the final report.)_

## Tested in ChatGPT (second account)
_(Daniyal: your results here.)_

## What I changed or refused (for the defence)
_(Daniyal)_

## Reflection
- What I learned:
- What was hard and how I got past it:
- What I will learn next on my own:
