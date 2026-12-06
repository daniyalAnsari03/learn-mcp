# PROGRESS.md update for Step 07 (draft by Claude; copy into PROGRESS.md yourself, don't commit this file)

- **Current step:** 07 (multi-tenancy) built, deployed and tested; NOTES.md, commit, tag `step-07-done` and form update left.
- **Done steps:** 00, 01, 02, 03, 04 (tag `step-04-done` still missing), 05, 06, 07 (untagged).
- **Live URL (step 07):** https://learn-mcp-step-07.daniyal-fde.workers.dev/mcp
- **Resources (step 07):** Worker `learn-mcp-step-07`; D1 `learn-mcp-step-07-auth`; KV `learn-mcp-step-07-cache`; Hyperdrive `learn-mcp-step-07-shared` (neondb) and `learn-mcp-step-07-enterprise` (enterprise), caching off, user `stockroom_worker`; Neon project `learn-mcp-steps-05-12`, branches `step-07` (databases `neondb` + `enterprise`) and `step-07-dev`.
- **Decisions:** shared tables + forced RLS for most companies; a dedicated Neon database (second database on the step-07 branch) for the enterprise tier, chosen through a `tenants` table and a tenant router; company only from the token; membership and role re-checked in D1 every request; SSO (optional prompt 6) skipped; invitations only accepted by a verified matching email.
- **Tests:** 119/119 local (`npm test`); deployed: two companies isolated in Claude and ChatGPT (marker order SO-9999 refused to the other company).
- **Open issues:** `step-07-dev` branch not yet migrated (needed only for `npm run dev`: `npm run migrate`, `npm run create-worker-role`); the enterprise database shares the step-07 branch's compute (no noisy-neighbour protection; a separate Neon project would give that); `step-04-done` tag missing.
