# Release checklist (step 18)

One release = one commit on `main` that CI deployed to staging and that I then
approved for production.

## 1. Before merging to main

- [ ] Version: bump `"version"` in `package.json` (MAJOR when a tool, its
      arguments or its result change in a way that breaks saved prompts or
      clients; MINOR for a new tool or field; PATCH for fixes).
- [ ] Changelog: add a line to the table at the end of this file
      (version, date, what changed, anything a client must do).
- [ ] A changed tool description or schema? Run the eval prompts that use it
      (manual pass, or `npm run evals` with credits) before merging.
- [ ] New `db/migrations` file? Run `npm run migrate:all` with `MIGRATE_ALL`
      listing the production AND staging keys, so the schema is there before
      the code that needs it (migrations only add; code never depends on a
      column that a rollback would remove).
- [ ] `npm run typecheck`, `npm test` and `npm run check:architecture` pass locally.

## 2. CI does (watch it in the Actions tab)

- [ ] tests + architecture green (includes the cross-tenant suite)
- [ ] staging deployed, smoke check passed
- [ ] release gate OPEN (it says AUTOMATED or MANUAL; MANUAL means the last
      manual pass was graded, so make sure it is recent enough for this change)

## 3. Try staging by hand (5 minutes)

- [ ] Connect staging in one client and run sections 1.2, 2.1, 3.1 and 6.1 of `TEST-PLAN.md`.

## 4. Approve production

- [ ] Actions > the run > **Review deployments** > production > **Approve and deploy**
- [ ] Note the new **Version ID** from the deploy log
- [ ] Production smoke check passed

## 5. Gradual rollout (optional, for risky changes)

Instead of approving the full deploy, upload the version and send part of the
traffic to it:

```powershell
npx wrangler versions upload
npx wrangler versions deploy <new-version-id>@10% <old-version-id>@90%
```

Watch for 15 minutes (section 6), then move to 100%, or back to 0% if errors rise.
With so few users today, a full deploy plus a fast rollback is usually enough.

## 6. Watch after each release (15 minutes)

- Logs: Cloudflare > Workers & Pages > `learn-mcp-step-18` > Observability > Events,
  filter `event = tool_call AND outcome = error`, group by `tool` and `error_type`.
  Compare with the hour before the release.
- Traces: open one slow tool call; check the `neon.transaction`, `queue.send`
  and `workflow.call` spans for a new slow step.
- Metrics: error rate and p95 duration on the Worker's Metrics tab.
- Queues: backlog of `learn-mcp-step-18-order-imports` and `-events` not growing;
  dead-letter queues empty.
- Live: `npx wrangler tail learn-mcp-step-18 --format json` while calling a tool.
- Run `TEST-PLAN.md` in both clients for a release that changed tools or widgets.

**Roll back when:** errors on any tool rise clearly above the hour before, a
smoke check fails, a client cannot sign in, or ANY cross-tenant result shows up.

## 7. Roll back (one step)

```powershell
npx wrangler deployments list                # find the last good version
npx wrangler rollback <last-good-version-id> --message "why"
npm run smoke -- https://learn-mcp-step-18.daniyal-fde3.workers.dev
```

(Dashboard alternative: Workers & Pages > `learn-mcp-step-18` > Deployments >
the last good one > Rollback.)

What a rollback does NOT undo: D1 or Neon migrations, data written by the bad
version, queue messages already sent, or Workflow runs already started. That is
why migrations only add things and consumers are idempotent. Staging rolls
back the same way with `--env staging`.

When a release fails halfway (review point C5), CI runs the D1 migration
BEFORE the deploy, so:

- **Migration worked, deploy failed:** the old Worker is still live on the new
  schema. That is safe because migrations only ADD (new tables or columns the
  old code ignores). Do not undo the migration: fix the deploy and run CI again.
- **Migration failed partway:** do not run it again blindly. Check
  `npx wrangler d1 migrations list <db> --remote` (and the Neon migration
  ledger) to see what was applied, then write a new migration that finishes
  the job. Never run destructive SQL by hand on production.
- **Queue or Workflow messages changed shape:** the old and new consumers must
  both accept the messages in flight; add new fields as optional first.

After a rollback: write what happened below, fix forward on a branch, and
release again through CI.

## Practice rollback

| Date | From version | To version | Smoke after | Time taken | Notes |
| --- | --- | --- | --- | --- | --- |
| 2026-12-09 | `1dcf4fc0` (practice release, same code, `wrangler versions upload` + `versions deploy @100%`) | `adf8ba5d` (last known good, both secrets) | passed | about 1 minute | Production only. Rolled back to the version after the second `secret put`, not to `24050eee` (no secrets) or `28d62fce` (one secret): a version keeps the secrets it was made with, so rolling back too far would break sign-in or confirmations. |

## Changelog

| Version | Date | What changed | Client action needed |
| --- | --- | --- | --- |
| 0.1.0 | 2026-12-09 | Step 18: staging + production environments, CI/CD with release gate, smoke checks | none |
