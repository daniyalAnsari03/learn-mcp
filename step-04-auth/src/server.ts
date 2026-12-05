import { env } from "cloudflare:workers";
import { z } from "zod";
import { McpServer, ResourceNotFoundError, ResourceTemplate } from "@modelcontextprotocol/server";
import {
  createNote,
  createNoteInput,
  deleteNote,
  deleteNoteOutput,
  getNote,
  InvalidCursorError,
  listNoteSummaries,
  listNotes,
  listNotesInput,
  listNotesOutput,
  NOTE_URI_TEMPLATE,
  noteIdInput,
  noteOutput,
  noteUri,
  summarizeNotesArgs,
  summarizeNotesText,
} from "./notes";
import { isAdmin, type MembershipStore, type Principal } from "./tenant";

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

/** What the factory is told for ONE request. */
export type ServerOptions = {
  /** Who is calling and for which company: from the verified token, never from tool input. */
  principal: Principal;
  /** Where company memberships are read (D1 in production). */
  members: MembershipStore;
};

/**
 * Factory: builds a brand-new MCP server for ONE request, for ONE signed-in
 * user. createMcpHandler calls this on every request, so nothing here
 * outlives the request. The notes live in Workers KV (env.NOTES), never in
 * memory, and every KV key starts with org:<orgId>:user:<userId>:.
 *
 * Every tool returns structuredContent (checked against its outputSchema)
 * plus a short text summary for clients that only show text.
 */
export function createServer({ principal, members }: ServerOptions): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-04",
    version: "0.1.0",
  });

  // The edge: the only place that touches the Cloudflare binding.
  const kv = env.NOTES;
  // The tenant scope for every notes call. Built once from the principal.
  const scope = { orgId: principal.orgId, userId: principal.userId };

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
        const result = await listNotes(kv, scope, input);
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
        const note = await getNote(kv, scope, input);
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
        const note = await createNote(kv, scope, input);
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
        const deleted = await deleteNote(kv, scope, input);
        if (!deleted) return notFound(input.id);
        return {
          content: [{ type: "text", text: `Deleted note ${input.id}.` }],
          structuredContent: { id: input.id, deleted: true as const },
        };
      }),
  );

  server.registerTool(
    "list_company_members",
    {
      title: "List company members",
      description:
        "List the people in the signed-in user's company, with their name, email and role (admin or member). Only company admins may use this; a member gets a clear 'not allowed' error. Takes no input: the company is always the one the user connected with.",
      inputSchema: z.object({}),
      outputSchema: z.object({
        members: z.array(
          z.object({
            userId: z.string().describe("The person's user ID."),
            name: z.string().describe("The person's name."),
            email: z.string().describe("The person's email."),
            role: z.string().describe("Their role in the company: admin or member."),
          }),
        ),
      }),
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async () => {
      // The role was read from the membership table at the start of THIS request.
      if (!isAdmin(principal.role)) {
        return toolError("Not allowed (403): only company admins can list company members. Ask an admin of your company.");
      }
      return guard("list_company_members", async () => {
        const list = await members.listMembers(principal.orgId);
        return {
          content: [
            {
              type: "text" as const,
              text: `${list.length} member(s).\n${list.map((m) => `- ${m.name} <${m.email}> (${m.role})`).join("\n")}`,
            },
          ],
          structuredContent: { members: list },
        };
      });
    },
  );

  // ---------- Resources: each note at note://{id} (app or user picks these) ----------

  server.registerResource(
    "note",
    new ResourceTemplate(NOTE_URI_TEMPLATE, {
      // resources/list: one entry per note, so a user can pick one to attach.
      list: async () => {
        try {
          const notes = await listNoteSummaries(kv, scope);
          return {
            resources: notes.map((n) => ({
              uri: noteUri(n.id),
              name: `${n.account} (${n.kind}, ${n.createdAt.slice(0, 10)})`,
              description: n.preview,
              mimeType: "text/plain",
            })),
          };
        } catch (error) {
          console.error("[resources/list] storage error", error);
          throw new Error("The notes store could not be reached, so the notes could not be listed. Try again in a moment.");
        }
      },
    }),
    {
      title: "Account note",
      description: "One saved account note. Its content is the note's text.",
      mimeType: "text/plain",
      // Notes change often and belong to one user in one company, so
      // never let a shared cache keep them.
      cacheHint: { ttlMs: 0, cacheScope: "private" },
    },
    // resources/read: the note's text. The id is checked before KV is read.
    async (uri, { id }) => {
      const parsed = noteIdInput.safeParse({ id });
      if (!parsed.success) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}: the id must be a UUID.`);
      let note;
      try {
        note = await getNote(kv, scope, parsed.data);
      } catch (error) {
        console.error("[resources/read] storage error", error);
        throw new Error("The notes store could not be reached, so the note could not be read. Try again in a moment.");
      }
      if (!note) throw new ResourceNotFoundError(uri.href, `No note at ${uri.href}. It may have been deleted.`);
      return { contents: [{ uri: uri.href, mimeType: "text/plain", text: note.text }] };
    },
  );

  // ---------- Prompt: summarize_notes (the user picks this) ----------

  server.registerPrompt(
    "summarize_notes",
    {
      title: "Summarize this week's notes",
      description: "Summarize the last 7 days of account notes, grouped by account, with follow-ups. Optionally only for one account or kind.",
      argsSchema: summarizeNotesArgs,
    },
    // No side effects: it only builds the message. The model then uses the tools.
    (args) => ({
      messages: [{ role: "user" as const, content: { type: "text" as const, text: summarizeNotesText(args) } }],
    }),
  );

  return server;
}
