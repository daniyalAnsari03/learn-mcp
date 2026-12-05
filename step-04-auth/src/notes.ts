import { z } from "zod";
import { noteKey, userNotePrefix, type Principal } from "./tenant";

// Notes logic in plain TypeScript. It only needs "something like KV", passed
// in by the caller, so it holds no state of its own and is easy to test.

export const NOTE_KINDS = ["call", "meeting", "email", "task", "other"] as const;

// Every KV key is org:<orgId>:user:<userId>:note:<noteId>, built by the tenant
// helpers in tenant.ts. A user's notes are found by listing only their prefix.
/** Whose notes we are touching: always from the verified token, never from tool input. */
export type NoteScope = Pick<Principal, "orgId" | "userId">;
const PREVIEW_LENGTH = 80;

// Each note is also an MCP resource at note://{id} (step 3).
export const NOTE_URI_TEMPLATE = "note://{id}";

/** The resource URI for one note, e.g. note://3f2b8c1e-... */
export function noteUri(id: string): string {
  return `note://${id}`;
}

// resources/list returns every note in one answer, so cap it. Past this many
// notes the user still reaches the rest through list_notes or a note:// URI.
export const MAX_LISTED_RESOURCES = 200;

// ---------- Input schemas (one Zod schema per tool) ----------

export const listNotesInput = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("How many notes to return, from 1 to 50. Defaults to 20."),
  cursor: z
    .string()
    .min(1)
    .max(1000)
    .optional()
    .describe("Leave this out for the first page. To get the next page, pass the nextCursor from the previous list_notes result."),
});

export const noteIdInput = z.object({
  id: z.uuid().describe("The note's ID, a UUID such as '3f2b8c1e-...'. Get it from list_notes or create_note."),
});

export const createNoteInput = z.object({
  account: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .describe("The customer account the note is about, for example 'Karachi Foods'."),
  kind: z
    .enum(NOTE_KINDS)
    .default("other")
    .describe("What kind of contact this note records: call, meeting, email, task or other. Defaults to other."),
  text: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .describe("The note itself, in plain words, for example 'Called Ali, wants a price list on Friday.' Up to 2,000 characters."),
});

export type ListNotesInput = z.infer<typeof listNotesInput>;
export type NoteIdInput = z.infer<typeof noteIdInput>;
export type CreateNoteInput = z.infer<typeof createNoteInput>;

// ---------- Output schemas (what each tool returns as structuredContent) ----------

export const noteOutput = z.object({
  id: z.string().describe("The note's ID."),
  account: z.string().describe("The customer account the note is about."),
  kind: z.enum(NOTE_KINDS).describe("What kind of contact the note records."),
  text: z.string().describe("The full note text."),
  createdAt: z.string().describe("When the note was saved, ISO 8601 in UTC."),
});

const noteSummary = noteOutput.omit({ text: true }).extend({
  preview: z.string().describe(`The first ${PREVIEW_LENGTH} characters of the note. Use get_note for the full text.`),
});

export const listNotesOutput = z.object({
  notes: z.array(noteSummary).describe("The notes on this page."),
  nextCursor: z
    .string()
    .nullable()
    .describe("Pass this as cursor to list_notes for the next page; null when there are no more notes."),
});

export const deleteNoteOutput = z.object({
  id: z.string().describe("The ID of the note that was deleted."),
  deleted: z.literal(true).describe("Always true: the note is gone."),
});

// ---------- Shapes we store and return (from the schemas, so they never drift) ----------

export type Note = z.infer<typeof noteOutput>;

/** Kept in the KV key's metadata, so list_notes needs one KV call, not one per note. */
export type NoteSummary = z.infer<typeof noteSummary>;

type SummaryMetadata = Omit<NoteSummary, "id">;

// ---------- Logic ----------

export async function createNote(
  kv: KVNamespace,
  scope: NoteScope,
  input: CreateNoteInput,
  now: Date = new Date(),
): Promise<Note> {
  const note: Note = { id: crypto.randomUUID(), ...input, createdAt: now.toISOString() };
  const metadata: SummaryMetadata = {
    account: note.account,
    kind: note.kind,
    createdAt: note.createdAt,
    preview: note.text.slice(0, PREVIEW_LENGTH),
  };
  await kv.put(noteKey(scope, note.id), JSON.stringify(note), { metadata });
  return note;
}

/** Returns null when there is no note with that ID. */
export async function getNote(kv: KVNamespace, scope: NoteScope, { id }: NoteIdInput): Promise<Note | null> {
  return kv.get<Note>(noteKey(scope, id), "json");
}

/** Thrown when KV rejects a cursor (made up, or from an old listing), so the tool can say so clearly. */
export class InvalidCursorError extends Error {}

export async function listNotes(
  kv: KVNamespace,
  scope: NoteScope,
  { limit, cursor }: ListNotesInput,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  const prefix = userNotePrefix(scope);
  let page: KVNamespaceListResult<SummaryMetadata>;
  try {
    page = await kv.list<SummaryMetadata>({ prefix, limit, cursor });
  } catch (error) {
    // Without a cursor the failure is KV's own problem, so pass it on.
    if (cursor === undefined) throw error;
    throw new InvalidCursorError("That cursor is not valid. Call list_notes without a cursor to start from the first page.");
  }
  const notes = page.keys
    .filter((key) => key.metadata) // skip any key written without metadata
    .map((key) => ({ id: key.name.slice(prefix.length), ...key.metadata! }));
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

/**
 * Up to `max` note summaries, newest KV order, for resources/list. Walks KV's
 * pages itself, because resources/list has no limit argument of its own.
 */
export async function listNoteSummaries(kv: KVNamespace, scope: NoteScope, max: number = MAX_LISTED_RESOURCES): Promise<NoteSummary[]> {
  const all: NoteSummary[] = [];
  let cursor: string | undefined;
  do {
    const page = await listNotes(kv, scope, { limit: Math.min(50, max - all.length), cursor });
    all.push(...page.notes);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && all.length < max);
  return all;
}

// ---------- The summarize_notes prompt (step 3) ----------

// Prompt arguments are always strings on the wire, so tag is a short string.
export const summarizeNotesArgs = z.object({
  tag: z
    .string()
    .trim()
    .min(1)
    .max(100)
    .optional()
    .describe("Optional. Only summarize notes about this account or of this kind, for example 'Karachi Foods' or 'meeting'. Leave empty for all notes."),
});

export type SummarizeNotesArgs = z.infer<typeof summarizeNotesArgs>;

/**
 * The text of the summarize_notes prompt. It does no work itself: it tells
 * the model which tools and resources to use, so the model fetches the notes.
 */
export function summarizeNotesText({ tag }: SummarizeNotesArgs, now: Date = new Date()): string {
  const since = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const scope = tag
    ? `Only include notes whose account or kind matches "${tag}" (ignore case). If none match, say so plainly.`
    : "Include every account.";
  return [
    `Summarize this week's account notes (saved on or after ${since}).`,
    "",
    "How to get the notes:",
    "1. Call list_notes. If it returns nextCursor, call it again with that cursor until there are no more pages.",
    `2. Keep the notes whose createdAt is on or after ${since}. ${scope}`,
    "3. The list only has a short preview. For the full text of a note, call get_note with its id, or read its resource note://{id} if it is attached to this chat.",
    "",
    "Then write the summary:",
    "- Group it by account, with one or two lines per account.",
    "- End with a short list of follow-ups (who to call, what to send, by when) taken from the notes.",
    "- Use only what the notes say. Do not invent details, and do not change or delete any note.",
  ].join("\n");
}

/** Returns false when there was no note with that ID, so nothing was deleted. */
export async function deleteNote(kv: KVNamespace, scope: NoteScope, { id }: NoteIdInput): Promise<boolean> {
  const key = noteKey(scope, id);
  // KV's delete does not say whether the key existed, so check first.
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
