# Bad tool vs good tools

The bad version is in [src/bad-example/bad-notes-tool.ts](src/bad-example/bad-notes-tool.ts). It is never registered on the server. The good versions are the four tools in [src/server.ts](src/server.ts).

The model never reads our code. It picks a tool, and fills in its arguments, only from the tool's name, description and schema. So those three things decide whether a call is right.

| | Bad: `notes` | Good: `list_notes`, `get_note`, `create_note`, `delete_note` |
| --- | --- | --- |
| **Name** | One vague word. It matches almost any request, and some clients (claude.ai) search tool names for the user's words, so a vague name is found for the wrong requests. | Verb plus noun, in the user's own words ("list notes", "delete note"). Each name says exactly one job. |
| **Description** | None. The model must guess what the tool does and what `action` means. | Says what it does, what it returns, and when to use a sibling instead ("if you don't have the id, call list_notes first"). |
| **Input schema** | `action` is any string, `data` is anything. The model has to guess magic words like `"add"`, and a typo (`"create"`) only fails at run time. | Required fields, length limits (`account` 1 to 100, `text` 1 to 2,000), an enum for `kind`, a UUID for `id`, and a `.describe()` on every field. Bad calls are rejected before any code runs, with the field named. |
| **One job per tool** | One tool both writes and deletes. | Read and write are separate tools, so each can be trusted on its own. |
| **Annotations** | None, so the host must assume the worst and ask every time, or worse, cannot warn before a delete. | Read tools are `readOnlyHint`, `delete_note` is `destructiveHint`, so the host can run reads freely and confirm before a delete. |
| **Output** | `"ok"`, with no id. The model cannot refer to the note it just made. | `structuredContent` checked by an output schema, plus a short text line that includes the id. |
| **Errors** | `throw new Error("bad action")`, or `"ok"` when nothing was deleted. The model learns nothing. | `isError` with a next step ("No note with id …, call list_notes to see the ids"), and internal details stay in the logs. |

## Why the good version gets called correctly more often

1. **It is found.** Clear names and first words match what the user says, so the right tool is in front of the model.
2. **It is chosen.** The description tells the model when to use it and when to use a sibling, so it does not pick the wrong one.
3. **It is filled in right.** The schema shows the allowed values and limits, so the model's first attempt is usually valid, and a wrong one fails early with the field named.
4. **It recovers.** When something goes wrong, the error says what to do next, so the model can fix the call instead of giving up or guessing.
5. **It is safe.** Annotations let Claude and ChatGPT ask before a delete and skip the question for reads.
