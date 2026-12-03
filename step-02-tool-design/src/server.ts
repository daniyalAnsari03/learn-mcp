import { env } from "cloudflare:workers";
import { McpServer } from "@modelcontextprotocol/server";
import {
  createNote,
  createNoteInput,
  deleteNote,
  deleteNoteOutput,
  getNote,
  InvalidCursorError,
  listNotes,
  listNotesInput,
  listNotesOutput,
  noteIdInput,
  noteOutput,
} from "./notes";

/** A tool error the model can read and act on (isError), instead of a crash. */
function toolError(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

/** Told to the model when a note id is not in KV. */
function notFound(id: string) {
  return toolError(
    `No note with id ${id}. It may have been deleted, or the id may be wrong. Call list_notes to see the notes and their ids. A note created in the last minute may not show up yet, so wait a moment and try again.`,
  );
}

/**
 * Runs a tool's work and turns an unexpected storage failure into a short,
 * safe message. The real error goes to the Worker logs only, never to the
 * model, so no internal details leak.
 */
export async function guard<T>(tool: string, work: () => Promise<T>): Promise<T | ReturnType<typeof toolError>> {
  try {
    return await work();
  } catch (error) {
    if (error instanceof InvalidCursorError) return toolError(error.message);
    console.error(`[${tool}] storage error`, error);
    return toolError(`The notes store could not be reached, so ${tool} did nothing. Try again in a moment.`);
  }
}

/**
 * Factory: builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this on every request, so nothing here outlives
 * the request. The notes live in Workers KV (env.NOTES), never in memory.
 *
 * Every tool returns structuredContent (checked against its outputSchema)
 * plus a short text summary for clients that only show text.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-02",
    version: "0.1.0",
  });

  // The edge: the only place that touches the Cloudflare binding.
  const kv = env.NOTES;

  server.registerTool(
    "list_notes",
    {
      title: "List account notes",
      description:
        "List the saved account notes (notes on customer calls, meetings and emails), in no particular order. Returns each note's id, account, kind, date and a short preview, plus nextCursor when there are more. Use this to browse notes or to find a note's id; to read one note in full, use get_note.",
      inputSchema: listNotesInput,
      outputSchema: listNotesOutput,
      // Only reads KV, so a host may run it without asking.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guard("list_notes", async () => {
        const result = await listNotes(kv, input);
        if (result.notes.length === 0) {
          // An empty list is a normal answer, not an error: say what to do next.
          return {
            content: [{ type: "text", text: "There are no notes yet. Use create_note to save one." }],
            structuredContent: result,
          };
        }
        const more = result.nextCursor ? " More notes are available: pass nextCursor to get them." : "";
        const lines = result.notes.map((n) => `- ${n.account} (${n.kind}, ${n.createdAt}): ${n.preview} [id ${n.id}]`);
        return {
          content: [{ type: "text", text: `${result.notes.length} note(s).${more}\n${lines.join("\n")}` }],
          structuredContent: result,
        };
      }),
  );

  server.registerTool(
    "get_note",
    {
      title: "Get one account note",
      description:
        "Get the full text of one account note by its id. Use this when you already have the id; if you don't, call list_notes first to find it.",
      inputSchema: noteIdInput,
      outputSchema: noteOutput,
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guard("get_note", async () => {
        const note = await getNote(kv, input);
        if (!note) return notFound(input.id);
        return {
          content: [{ type: "text", text: `${note.account} (${note.kind}, ${note.createdAt}): ${note.text}` }],
          structuredContent: note,
        };
      }),
  );

  server.registerTool(
    "create_note",
    {
      title: "Create an account note",
      description:
        "Save a new note about a customer account, such as a call, meeting or email ('Called Ali at Karachi Foods, wants a price list on Friday'). Returns the new note with its id. Creates a new note every time; it does not edit an existing one.",
      inputSchema: createNoteInput,
      outputSchema: noteOutput,
      // Writes data but deletes nothing. Not idempotent: calling it twice saves two notes.
      annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) =>
      guard("create_note", async () => {
        const note = await createNote(kv, input);
        return {
          content: [{ type: "text", text: `Saved a note for ${note.account} (kind: ${note.kind}, id ${note.id}).` }],
          structuredContent: note,
        };
      }),
  );

  server.registerTool(
    "delete_note",
    {
      title: "Delete an account note",
      description:
        "Permanently delete one account note by its id. This cannot be undone. If you don't have the id, call list_notes first to find it.",
      inputSchema: noteIdInput,
      outputSchema: deleteNoteOutput,
      // Destructive: hosts should ask the user before running it.
      // Idempotent: deleting the same id again changes nothing more.
      annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    },
    async (input) =>
      guard("delete_note", async () => {
        const deleted = await deleteNote(kv, input);
        if (!deleted) return notFound(input.id);
        return {
          content: [{ type: "text", text: `Deleted note ${input.id}.` }],
          structuredContent: { id: input.id, deleted: true as const },
        };
      }),
  );

  return server;
}
