# Step 02 Notes

**Live MCP URL:** https://learn-mcp-step-02.daniyal-fde.workers.dev/mcp

**Done when** 4 notes tools live hain aur Claude aur ChatGPT dono har test prompt par sahi tool chunte hain. **Result: haan.**

## What this server does

Stockroom's account notes for sales reps, on Cloudflare Workers at `/mcp`, with no auth yet. Four tools, stored in Workers KV (binding `NOTES`, namespace `learn-mcp-step-02-notes`), never in the Worker's memory:

| Tool | What it does | Annotations |
| --- | --- | --- |
| `list_notes` | Lists notes (id, account, kind, date, 80-character preview), 1 to 50 per page, with `nextCursor` | `readOnlyHint` |
| `get_note` | Full text of one note by its UUID | `readOnlyHint` |
| `create_note` | Saves a note: `account` (1 to 100 chars), `kind` (call, meeting, email, task, other), `text` (1 to 2,000 chars) | write, not idempotent |
| `delete_note` | Permanently deletes one note by its UUID | `destructiveHint` |

- The notes logic is plain TypeScript in `src/notes.ts`. `src/server.ts` registers the tools and is the only file that touches the KV binding.
- Every tool has a Zod input and output schema, and returns `structuredContent` plus one short text line.
- Errors are recoverable (`isError`) and tell the model the next step, for example "call list_notes to see the ids". KV failures return a short, safe message, and the real error goes only to the Worker logs.
- `TOOL-DESIGN.md` compares a deliberately bad tool (`src/bad-example/bad-notes-tool.ts`, never registered) with the four good ones.

## Run, test and deploy

Run these inside `step-02-tool-design/`.

```powershell
npm install
npm run typecheck   # wrangler types && tsc
npm test            # 11 tests: notes logic, 20 concurrent creates read back from KV, annotations, errors
npm run deploy      # publishes learn-mcp-step-02
```

The KV namespace was created once with `npx wrangler kv namespace create learn-mcp-step-02-notes`, and its id is in `wrangler.jsonc` (an id, not a secret).

## Testing in Claude and ChatGPT

I sent Roman Urdu prompts that do not name any tool (save a call note, list notes, show a full note, save a meeting note, delete a note), even though the tool descriptions are in English. Neither client picked a wrong tool.

- **Claude:** saved, listed, showed and deleted the notes correctly. In the screenshot some calls appear only as "Used ... integration", and I added a few messages of my own (for example I asked it to delete the duplicate note together with the Lahore note).
- **ChatGPT:** saved both notes, listed them and deleted the right one. For "show the full note" it made no new tool call and answered from the list it already had, which was enough because the note was shorter than the 80-character preview. ChatGPT shows action labels ("Recording ...", "Deleting Account Note permanently") instead of tool names.

Screenshots: `claude.png`, `chatgpt.png`, `chatgpt-2.png` (same chat with the tool steps opened).

## Problems solved

- In the first Claude test I also copied the expected tool name with the prompt, so the model was told the tool. I did the test again with only the prompts.
- Claude's free plan allows one custom connector, so I removed the step 01 connector first.
- Right after the redeploy, the live server still answered with the old text for about 20 seconds before the new version took over.

## Known limits

- No login yet: anyone with the URL can read and delete the notes, so I keep no real customer data here. Step 4 adds auth and per-user notes.
- KV is eventually consistent: a new note can take up to a minute to show in other regions, and the not-found error says so.

## What I changed or refused from Claude's proposals

Haan. Claude ne test prompts English mein diye the, maine unhein Roman Urdu mein karwaya. Is se ye bhi test ho gaya ke model Roman Urdu se bhi sahi tool chunta hai.

## Reflection

- **What I learned:** Error mein model ko agla qadam batana chahiye, aur andar ki technical tafseel sirf logs mein rakhni chahiye.
- **What was hard and how I got past it:** Ye samajhna mushkil tha ke asal error model ko kyun nahi dete. ATM wali misal se samjha: screen par sirf "baad mein try karein" aata hai, andar ki kahani nahi.
- **What I will learn next on my own:** Step 4 ka auth, taake notes har user ke apne hon.
