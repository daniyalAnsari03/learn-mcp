# Observability: where to look when something breaks (step 18)

The server writes **structured logs** (one JSON object per line), **traces** with custom spans, and Cloudflare keeps **metrics** for the Worker. All three are on in `wrangler.jsonc` (`observability.enabled`, `observability.logs`, `observability.traces`, sampling 100% while traffic is tiny).

## What is logged

Every tool call writes exactly one line, from the tool guard (`src/tool-guard.ts`, through `logEvent` in `src/observability.ts`):

```json
{"level":"info","event":"tool_call","org_id":"…","user_id":"…","request_id":"…","tool":"create_order","outcome":"ok","duration_ms":412}
```

| Field | Meaning |
| --- | --- |
| `event` | `tool_call`, `db_transaction`, `queue_send`, `workflow_call`, … |
| `org_id`, `user_id`, `request_id` | Who, for which company, which request (opaque ids from the verified token) |
| `tool` | The tool name |
| `outcome` | `ok`, `error`, `refused`, `confirmation_needed`, `rate_limited`, `task_started` (the same words as the audit log) |
| `error_type` | Only when something failed: a Postgres code (`pg_23505`), an error class (`TypeError`), or `tool_error` for a recoverable error the tool returned |
| `duration_ms` | Time inside the server for this call |
| `db_binding`, `read_only` | For `db_transaction`: which Hyperdrive config (shared or a dedicated company's) and whether it was read-only |

**Never logged:** tool arguments or results, names, emails, CSV rows, SQL text or values, tokens, secrets, error messages (a Postgres message can quote a row). `logRecord` keeps an allow-list of fields, cuts long values and replaces anything that looks like an email; `test/observability.test.ts` proves it.

## Traces and custom spans

Each request gets a trace automatically (the fetch, the D1, KV, Durable Object and Queue calls). `withSpan` in `src/observability.ts` adds our own spans around the work the automatic trace cannot name:

| Span | Where | Attributes |
| --- | --- | --- |
| `mcp.tool_call` | every tool call (tool guard) | `tool`, `org_id`, `outcome` |
| `neon.transaction` | every `forTenant` (src/db.ts) | `db.binding`, `db.read_only`, `org_id` |
| `queue.send` | order-import batches and event drains | `queue`, `messages` |
| `workflow.call` | start / status / approve / confirm / cancel of a sales-report run | `workflow.action`, `report_id` |

A slow `create_order` then shows whether the time went to waiting for the Neon connection (`neon.transaction` long, almost no query time: a sleeping branch or the pool) or to the queue send.

## Where to look

1. **One request, live:** `npx wrangler tail learn-mcp-step-18 --format json` while you call a tool from Claude or ChatGPT.
2. **Search past logs:** Cloudflare dashboard > Workers & Pages > `learn-mcp-step-18` > **Observability** > **Events**. Filter on the JSON fields, for example `event = tool_call AND outcome = error`, or `tool = create_order`, then group by `error_type`. Keep the time range small.
3. **A trace:** same page > **Traces**. Open a request to see its spans (`mcp.tool_call`, `neon.transaction`, …) and their durations. Retention is 7 days.
4. **Metrics:** Workers & Pages > `learn-mcp-step-18` > **Metrics**: requests, errors, CPU time and duration percentiles. Queue backlog: **Queues** > `learn-mcp-step-18-order-imports`. Workflow runs: **Workflows** > `learn-mcp-step-18-sales-report`.
5. **Who did it (for an admin):** the `list_audit_log` tool, or the `audit_log` table in Neon. The audit log is the business record; logs are for debugging.

## When something breaks

| Symptom | Look at | Likely cause |
| --- | --- | --- |
| A client says "the tool failed" | Events: `tool = <name> AND outcome = error`, then `error_type` | `pg_…` codes: a database problem (`pg_57014` statement timeout, `pg_42501` RLS or rights); an error class: a bug, read the trace |
| Every call is slow | Traces: `neon.transaction` duration | The Neon branch is asleep (first call wakes it), or Hyperdrive cannot reach it |
| Calls refused for one user | Events: `outcome = rate_limited` or `refused` for that `user_id` | The per-user call limit (120 a minute) or the write limit; or a company/user argument was sent |
| An import never finishes | Events: `event = queue_send` for the `import_id`; Queues dashboard backlog; `get_import_status` | The consumer is failing (see its `error_type`) and messages are going to the dead-letter queue |
| A report stays "running" | Workflows dashboard for the report id; events `workflow_call` | A step is retrying (Neon), or it is waiting for approval |
| Sign-in fails | Events on `/api/auth/*` requests (status codes), D1 dashboard | Wrong `BETTER_AUTH_URL`, missing `BETTER_AUTH_SECRET` secret, D1 migrations not applied |

## Cost

Cloudflare's traces docs say that from 1 December 2026 stored traces count toward its observability ingestion and storage pricing. I have not checked the free plan's exact allowance; check it on Cloudflare's pricing page. Traffic in this bootcamp is a few hundred calls, and if it ever grows, lower `head_sampling_rate` in `wrangler.jsonc` (0.1 keeps one request in ten).
