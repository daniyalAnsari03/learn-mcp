import { z } from "zod";

// Notes logic in plain TypeScript. It only needs "something like KV", passed
// in by the caller, so it holds no state of its own and is easy to test.

export const NOTE_KINDS = ["call", "meeting", "email", "task", "other"] as const;

// Every KV key for a note starts with this prefix, so list_notes can find them.
const KEY_PREFIX = "note:";
const PREVIEW_LENGTH = 80;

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
  await kv.put(KEY_PREFIX + note.id, JSON.stringify(note), { metadata });
  return note;
}

/** Returns null when there is no note with that ID. */
export async function getNote(kv: KVNamespace, { id }: NoteIdInput): Promise<Note | null> {
  return kv.get<Note>(KEY_PREFIX + id, "json");
}

/** Thrown when KV rejects a cursor (made up, or from an old listing), so the tool can say so clearly. */
export class InvalidCursorError extends Error {}

export async function listNotes(
  kv: KVNamespace,
  { limit, cursor }: ListNotesInput,
): Promise<{ notes: NoteSummary[]; nextCursor: string | null }> {
  let page: KVNamespaceListResult<SummaryMetadata>;
  try {
    page = await kv.list<SummaryMetadata>({ prefix: KEY_PREFIX, limit, cursor });
  } catch (error) {
    // Without a cursor the failure is KV's own problem, so pass it on.
    if (cursor === undefined) throw error;
    throw new InvalidCursorError("That cursor is not valid. Call list_notes without a cursor to start from the first page.");
  }
  const notes = page.keys
    .filter((key) => key.metadata) // skip any key written without metadata
    .map((key) => ({ id: key.name.slice(KEY_PREFIX.length), ...key.metadata! }));
  return { notes, nextCursor: page.list_complete ? null : page.cursor };
}

/** Returns false when there was no note with that ID, so nothing was deleted. */
export async function deleteNote(kv: KVNamespace, { id }: NoteIdInput): Promise<boolean> {
  const key = KEY_PREFIX + id;
  // KV's delete does not say whether the key existed, so check first.
  if ((await kv.get(key)) === null) return false;
  await kv.delete(key);
  return true;
}
