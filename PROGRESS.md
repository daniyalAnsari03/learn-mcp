# Bootcamp progress

Deadline: Sunday 13 Dec 2026, 11:59 PM PKT. One submission form, editable until the deadline.

## Current step

Step 04: Auth (next). Milestone step, needs a defence video.

## Steps

| Step | Status | Live /mcp URL | Tag |
| --- | --- | --- | --- |
| 00 Readiness check | NOTES.md committed; checks 3 to 7 still to finish | n/a | not yet |
| 01 Hello World | Built, tested (6 tests), live in Claude and ChatGPT | https://learn-mcp-step-01.daniyal-fde.workers.dev/mcp | `step-01-done` |
| 02 Tool Design | 4 notes tools on Workers KV, tested (11 tests), live in Claude and ChatGPT | https://learn-mcp-step-02.daniyal-fde.workers.dev/mcp | `step-02-done` |
| 03 Resources and Prompts | Notes as note://{id} resources and a summarize_notes prompt, tested (19 tests); prompt works in Claude, resources shown in MCP Inspector | https://learn-mcp-step-03.daniyal-fde.workers.dev/mcp | `step-03-done` |

## Decisions

- Cloudflare workers.dev subdomain: `daniyal-fde`.
- MCP SDK v2 is `@modelcontextprotocol/server`, pinned to the version `agents` lists as its peer dependency.
- Tests use `@cloudflare/vitest-plugin` (the old `@cloudflare/vitest-pool-workers` is deprecated).
- ChatGPT custom MCP server is available on my account; use **No authentication** until step 4.
- Step 02: notes live in Workers KV (binding `NOTES`); the notes logic is plain TypeScript in `src/notes.ts`.
- Test prompts are written in Roman Urdu and never name a tool.
- Step 03: own KV namespace `learn-mcp-step-03-notes`; list-changed notification sent with `handler.notify`.
- Step 03: claude.ai shows MCP prompts but not resources; ChatGPT shows neither (tools only); MCP Inspector shows both.

## Open issues

- Step 00: finish checks 3 to 7, then tag `step-00-done`.
- Steps 01, 02 and 03: done (form updated 2026-12-04).
- Steps 01 to 03 have no login yet: keep no real customer data in them.
- `npm audit` shows high advisories inside wrangler/miniflare (local dev tools only). Recheck when wrangler updates.
