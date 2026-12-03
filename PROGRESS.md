# Bootcamp progress

Deadline: Sunday 13 Dec 2026, 11:59 PM PKT. One submission form, editable until the deadline.

## Current step

Step 03: Resources and Prompts (next).

## Steps

| Step | Status | Live /mcp URL | Tag |
| --- | --- | --- | --- |
| 00 Readiness check | NOTES.md committed; checks 3 to 7 still to finish | n/a | not yet |
| 01 Hello World | Built, tested (6 tests), live in Claude and ChatGPT | https://learn-mcp-step-01.daniyal-fde.workers.dev/mcp | `step-01-done` |
| 02 Tool Design | 4 notes tools on Workers KV, tested (11 tests), live in Claude and ChatGPT | https://learn-mcp-step-02.daniyal-fde.workers.dev/mcp | `step-02-done` |

## Decisions

- Cloudflare workers.dev subdomain: `daniyal-fde`.
- MCP SDK v2 is `@modelcontextprotocol/server`, pinned to the version `agents` lists as its peer dependency.
- Tests use `@cloudflare/vitest-plugin` (the old `@cloudflare/vitest-pool-workers` is deprecated).
- ChatGPT custom MCP server is available on my account; use **No authentication** until step 4.
- Step 02: notes live in Workers KV (binding `NOTES`); the notes logic is plain TypeScript in `src/notes.ts`.
- Test prompts are written in Roman Urdu and never name a tool.

## Open issues

- Step 00: finish checks 3 to 7, then tag `step-00-done`.
- Step 01 and 02: done (form updated 2026-12-03).
- Step 01 and 02 servers have no login yet: keep no real customer data in them.
- `npm audit` shows a high `ws` advisory inside wrangler/miniflare (local dev tools only). Recheck when wrangler updates.
