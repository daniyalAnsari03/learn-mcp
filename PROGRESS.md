# Bootcamp progress

Deadline: Sunday 13 Dec 2026, 11:59 PM PKT. One submission form, editable until the deadline.

## Current step

Step 05 done (tag step-05-done). Next: Step 06 (Neon production: Hyperdrive, writes, row-level security).

## Steps

| Step | Status | Live /mcp URL | Tag |
| --- | --- | --- | --- |
| 00 Readiness check | NOTES.md committed; checks 3 to 7 still to finish | n/a | not yet |
| 01 Hello World | Built, tested (6 tests), live in Claude and ChatGPT | https://learn-mcp-step-01.daniyal-fde.workers.dev/mcp | `step-01-done` |
| 02 Tool Design | 4 notes tools on Workers KV, tested (11 tests), live in Claude and ChatGPT | https://learn-mcp-step-02.daniyal-fde.workers.dev/mcp | `step-02-done` |
| 03 Resources and Prompts | Notes as note://{id} resources and a summarize_notes prompt, tested (19 tests); prompt works in Claude, resources shown in MCP Inspector | https://learn-mcp-step-03.daniyal-fde.workers.dev/mcp | `step-03-done` |
| 04 Auth | Better Auth + D1, companies and roles, tested (59 tests), live in Claude and ChatGPT. Defence video and tag still to do | https://learn-mcp-step-04.daniyal-fde.workers.dev/mcp | not yet |
| 05 Relational Databases | Neon Postgres, 1NF to 3NF, 3 read-only tools, 65 tests on Neon, live in Claude and ChatGPT | https://learn-mcp-step-05.daniyal-fde.workers.dev/mcp | `step-05-done` |

## Decisions

- Cloudflare workers.dev subdomain: `daniyal-fde`.
- MCP SDK v2 is `@modelcontextprotocol/server`, pinned to the version `agents` lists as its peer dependency.
- Tests use `@cloudflare/vitest-plugin` (the old `@cloudflare/vitest-pool-workers` is deprecated).
- ChatGPT custom MCP server is available on my account; use **No authentication** until step 4.
- Step 02: notes live in Workers KV (binding `NOTES`); the notes logic is plain TypeScript in `src/notes.ts`.
- Test prompts are written in Roman Urdu and never name a tool.
- Step 03: own KV namespace `learn-mcp-step-03-notes`; list-changed notification sent with `handler.notify`.
- Step 03: claude.ai shows MCP prompts but not resources; ChatGPT shows neither (tools only); MCP Inspector shows both.
- Step 05: one Neon project for steps 05 to 12 (region Singapore), branches step-05 (deployed) and step-05-dev (tests and experiments). Tests create their own temporary database inside step-05-dev.
- Step 05: tools use fixed SQL, run in a READ ONLY transaction, and filter by org_id from the token. Row-level security comes in step 6.

## Open issues

- Step 00: finish checks 3 to 7, then tag `step-00-done`.
- Steps 01, 02 and 03: done (form updated 2026-12-04).
- Steps 01 to 03 have no login yet: keep no real customer data in them.
- `npm audit` shows high advisories inside wrangler/miniflare (local dev tools only). Recheck when wrangler updates.
- Step 04: defence video, link in NOTES.md, tag step-04-done (put it on the "Step 04: add chatgpt.png" commit).
- Form: make sure it shows last step 05 and https://learn-mcp-step-05.daniyal-fde.workers.dev/mcp
- Step 05: the connector still uses the neondb_owner role; step 6 adds a separate role.
