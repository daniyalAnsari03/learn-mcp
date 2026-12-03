# Bootcamp progress

Deadline: Sunday 13 Dec 2026, 11:59 PM PKT. One submission form, editable until the deadline.

## Current step

Step 02: Designing Good Tools (next).

## Steps

| Step | Status | Live /mcp URL | Tag |
| --- | --- | --- | --- |
| 00 Readiness check | NOTES.md committed; checks 3 to 7 still to finish | n/a | not yet |
| 01 Hello World | Built, tested (6 tests), live in Claude and ChatGPT | https://learn-mcp-step-01.daniyal-fde.workers.dev/mcp | `step-01-done` |

## Decisions

- Cloudflare workers.dev subdomain: `daniyal-fde`.
- MCP SDK v2 is `@modelcontextprotocol/server`, pinned to the version `agents` lists as its peer dependency.
- Tests use `@cloudflare/vitest-plugin` (the old `@cloudflare/vitest-pool-workers` is deprecated).
- ChatGPT custom MCP server is available on my account; use **No authentication** until step 4.

## Open issues

- Step 00: finish checks 3 to 7, then tag `step-00-done`.
- Step 01: done (form updated 2026-12-03).
- `npm audit` shows a high `ws` advisory inside wrangler/miniflare (local dev tools only). Recheck when wrangler updates.
