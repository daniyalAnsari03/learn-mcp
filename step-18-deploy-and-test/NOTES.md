# Step 18 – Deploy and test

**Live /mcp URL (production):** https://learn-mcp-step-18.daniyal-fde3.workers.dev/mcp
Staging: https://learn-mcp-step-18-staging.daniyal-fde3.workers.dev/mcp

**Defence video:** DEFENCE_VIDEO_LINK (add after recording)

Done when: CI tests pass hone ke baad hi staging par deploy karta hai, aur prod meri approval ke baghair deploy nahi hota. **Yes** (first CI run: tests, then staging, then production waited for my approval; see "Tests").

## Accounts
- Cloudflare: my third free account (`daniyal-fde3`). Two Workers: `learn-mcp-step-18` (production) and `learn-mcp-step-18-staging`. Each has its own D1, KV, queues, Workflow, rate-limit namespace and two Hyperdrive configs (caching off).
- Neon: project `learn-mcp-step-17`, branch `step-18` (production) and branch `step-18-staging`. By mistake I made `step-18-staging` from `step-17` instead of `step-18`; it has the same schema, so it works.
- GitHub: repository secrets `CLOUDFLARE_API_TOKEN` (deploy-only token, 30 days) and `CLOUDFLARE_ACCOUNT_ID`; environments `staging` and `production` (production has me as Required reviewer).

## What I built
- **Staging environment** (`wrangler.jsonc` `env.staging`): every binding repeated, because Wrangler does not inherit bindings. Separate secrets per environment.
- **CI/CD** (`.github/workflows/step-18-ci.yml`): every push runs the architecture check and all tests (with the cross-tenant suite); a push to main deploys staging and runs the smoke check; the release gate runs; production waits for my Approve click.
- **Release gate** (`scripts/release-gate.ts`, `evals/gate.json`): blocks the release if the eval pass rate drops.
- **Smoke check** (`scripts/smoke.ts`): no token gives 401, and the OAuth metadata names the right `/mcp` URL.
- **Docs**: `DEPLOY.md`, `TEST-PLAN.md`, `RELEASE.md` (with the rollback runbook).

## My answers (in my words)
- Company kahan se aati hai: verified token se (ID card jaisa), phir D1 mein membership dobara check. Koi tool company input mein nahi leta.
- Company B ko A ka order kyun nahi mila: har query `org_id` se filter hoti hai, aur Neon RLS doosri deewar hai.
- Staging kyun: naya code pehle staging par aazmao, prod ka data aur users mehfooz rahen.
- Review ka C2 bug: CI mein staging URL aisi jagah se ban raha tha jise GitHub us waqt parhta hi nahi, to gate ke paas URL khali reh sakta tha. Fix: seedha URL likh diya.

## Cross-client test (production)
- **Claude** (company A, "Daniyal's company"): sales summary + widget, report Workflow, approve with confirmation (typed report id), policy search with citations (returns, lines 4 and 7), draft order SO-DF51070FEA with confirmation. All pass. Screenshots: `claude.png`, `claude-report-workflow.png`, `claude-search-approve.png`, `claude-draft-order.png`.
- **ChatGPT** (company B, a second account): sales summary widget pass. Asked for A's order SO-DF51070FEA: "not found", the same answer as a made-up id SO-ZZZZ999999. Returns policy is B's own (3 days, 15% fee, store credit), not A's. Screenshots: `chatgpt.png`, `chatgpt-isolation-*.png`.
- Not done: the same isolation test against staging. I tested isolation on production only.

## Rollback practice
Uploaded a new version (`1dcf4fc0`), deployed it at 100%, then `wrangler rollback` to `adf8ba5d`. Smoke passed after both, about 1 minute. I did not roll back to the very first version, because it was made before the secrets and would break sign-in. Details in `RELEASE.md`.

## Tests
- Typecheck, architecture check (R1 to R8) and eval/gate tests (12/12) pass.
- Full local run: 278 of 282. `user-state.test.ts` later passed 17/17 alone. `imports.test.ts`: 15/18; 3 tests stop at the 120-second timeout because each 50-row batch makes ~200 database round trips from my home to Neon Singapore. No assertion failed.
- **GitHub CI, first run (commit 6bed67e): all green.** architecture 7s, tests 3m 31s (all tests, including the 3 import tests, because the database is on the same machine), deploy-staging 35s, release-gate 16s, then production waited for my review until I clicked Approve and deploy (48s). Screenshots: `ci-waiting-approval.png`, `ci-green.png`.

## Second AI review (ChatGPT)
- Accepted and fixed: C2 (a real CI bug: job-level `env` cannot read `env.STAGING_URL`), C3 (one deploy concurrency group), B4 (job timeouts), B2 (smoke request timeout), B1 (gate deletes old results first), S3 (DEPLOY.md now says the Cloudflare account is shared), C5 (what to do if a release fails halfway).
- Refused: S1 (ARCHITECTURE.md rules R1 and R2 already keep `pg` and transactions in the tenant module) and D3 (staging and production deploy the same commit in one workflow run).
- Left for later: SHA-pinned actions (C4), authenticated smoke test (D4), Neon schema check in CI (D2).

## What I changed or refused (deviations)
- Custom domain ki jagah workers.dev, kyun ke custom domain paid hai.
- Anthropic API key nahi hai, is liye release gate MANUAL mode mein step 17 ki manual eval file grade karta hai (30/30 Claude, 30/30 ChatGPT). Review ne theek kaha ke ye fresh run nahi hai.
- `compatibility_date` stays 2026-12-06 (the newest date the installed workerd supports).
- Workers AI token (only for the local `setup-company` script, the live Worker uses the `AI` binding): 30 days.

## Reflection
- What I learned: staging aur production alag rakhna, aur CI mein approval ke baghair prod deploy na hona. Staging aur prod ke resources alag hain, phir bhi ek hi Cloudflare account hai, to account ka risk (access, billing, quota) share hota hai.
- What was hard and how I got past it: Cloudflare token ki permissions; har permission ek ek kar ke search kar ke Edit tick kiya, aur sirf apna account chuna.
- What I will learn next on my own: GitHub Actions.
