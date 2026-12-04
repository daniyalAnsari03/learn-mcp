# Step 03 Notes

**Live MCP URL:** https://learn-mcp-step-03.daniyal-fde.workers.dev/mcp

**Done when** har note `note://{id}` resource ke taur par list aur read hota hai, `summarize_notes` prompt chalta hai, aur dono live server par Claude ya MCP Inspector mein kaam karte dikhte hain. **Result: haan.**

## What this server does

The step 02 notes server (Workers KV, binding `NOTES`, namespace `learn-mcp-step-03-notes`) now offers the same notes in all three MCP ways:

| Feature | Primitive | Who picks it | Why this primitive |
| --- | --- | --- | --- |
| `list_notes` | Tool | The model | It takes arguments (`limit`, `cursor`) the model chooses. |
| `get_note` | Tool | The model | The model needs the full text on its own, in clients that don't show resources (ChatGPT, claude.ai today). |
| `create_note` | Tool | The model | It changes data. Resources and prompts must not have side effects. |
| `delete_note` | Tool | The model | Destructive (`destructiveHint`), so the host asks the user first. |
| `note://{id}` | Resource (template) | The app or user | A note is reference data a rep attaches on purpose. Listed by `resources/list`, read by `resources/read`, content = the note text (`text/plain`). |
| `summarize_notes` | Prompt | The user | A manager's repeated ask ("summarize this week's notes"). Optional `tag` matches an account or kind. It only builds a message telling the model to use `list_notes`, `get_note` and `note://` resources; it does nothing itself. |

Nothing needs to move. `get_note` overlaps the resource on purpose, because most clients only let the model use tools.

- New code: the resource and prompt are in `src/server.ts`; the prompt text and `listNoteSummaries` are plain TypeScript in `src/notes.ts`.
- `src/handler.ts` builds the `createMcpHandler` once. After `create_note` or a successful `delete_note`, the server calls `handler.notify.resourcesChanged()`, which sends `notifications/resources/list_changed`.
- Resource results use `cacheScope: "private"` and `ttlMs: 0`, so no shared cache keeps notes. Bad ids (not a UUID) are refused before KV is read.

## The list-changed notification

It only reaches a client that holds a `subscriptions/listen` stream open on the same handler, in the same Worker instance. A client on another instance doesn't hear it. That is fine here: the list is always read fresh from KV, so the client sees the change the next time it calls `resources/list`. Checked by hand with two curl commands against `npm run dev`: the listen stream got `notifications/subscriptions/acknowledged`, then `notifications/resources/list_changed` right after a note was created.

## Run, test and deploy

```powershell
npm install
npm test            # 19 tests: the 11 from step 02 + 8 for resources, prompt and notification
npm run deploy      # publishes learn-mcp-step-03
```

The test runtime doesn't let one request write to a stream another request opened, so the notification test checks that `notify.resourcesChanged` is called; the full stream was checked with curl.

## Testing in Claude, ChatGPT and the Inspector

- **Claude (claude.ai):** the prompt shows under **+ > Plugins** as "Summarize this week's notes", with a Tag box. With tag `meeting` Claude called `list_notes` and summarized only the Lahore Traders meeting note. Resources do **not** show anywhere to attach: under Connectors there is only an on/off switch and "Tool access". (`claude.png`)
- **ChatGPT:** the connector works through tools ("Mere saare notes dikhao" listed both notes). The **+** menu shows the connector only as one item: no notes to attach and no prompt. (`chatgpt.png`, `chatgpt-2.png`)
- **MCP Inspector (v2.13.0):** Resources tab listed the notes and `note://...` returned the Lahore Traders text; Prompts tab ran `summarize_notes` with tag `meeting`. (`inspector.png`, `inspector-prompt.png`)

## Why MCP prompts are rarely used today, and how a skill differs

A prompt is picked by the user from a menu, and only in clients that show prompts (ChatGPT doesn't). It loads only when the user picks it, and it is just a message. A skill served over MCP (step 10) is picked by the model when the task needs it, loads on demand, and can carry longer instructions. Because it doesn't need a prompt menu, it works in more clients.

## Changes from the README

- Notes have no tag field, so `tag` matches the account or kind (for example "Karachi Foods" or "meeting").

## Known limits

- Still no login: anyone with the URL can read and delete notes. No real customer data. Step 4 adds auth.
- `resources/list` returns at most 200 notes; the rest are still reachable with `list_notes`.

## What I changed or refused from Claude's proposals

Nahi, is step mein maine Claude ki koi baat nahi badli.

## Reflection

- **What I learned:** Tool model chunta hai, resource app ya user chunta hai, aur prompt user chunta hai. Aur har client teeno ko nahi dikhata.
- **What was hard and how I got past it:** MCP Inspector pehli dafa chalaya to samajh nahi aaya kahan kya bharna hai. Ek ek qadam kar ke server add kiya aur Resources tab mein note khula.
- **What I will learn next on my own:** Step 4 ka auth, taake notes sirf sahi user ko milen.
