import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createNote, createNoteInput, deleteNote, getNote, listNotes, noteIdInput } from "../src/notes";

// The notes logic, run against the local KV that the test runtime provides.
describe("notes", () => {
  it("creates a note and reads it back by id", async () => {
    const note = await createNote(env.NOTES, { account: "Karachi Foods", kind: "call", text: "Wants a price list on Friday." });
    expect(await getNote(env.NOTES, { id: note.id })).toEqual(note);
  });

  it("lists notes with a short preview, not the full text", async () => {
    const long = "x".repeat(500);
    const note = await createNote(env.NOTES, { account: "Lahore Traders", kind: "email", text: long });
    const { notes } = await listNotes(env.NOTES, { limit: 50 });
    const found = notes.find((n) => n.id === note.id);
    expect(found).toMatchObject({ account: "Lahore Traders", kind: "email" });
    expect(found!.preview.length).toBe(80);
  });

  it("deletes a note, and says false for a note that is not there", async () => {
    const note = await createNote(env.NOTES, { account: "Hyderabad Mart", kind: "other", text: "Remove me." });
    expect(await deleteNote(env.NOTES, { id: note.id })).toBe(true);
    expect(await getNote(env.NOTES, { id: note.id })).toBeNull();
    expect(await deleteNote(env.NOTES, { id: note.id })).toBe(false);
  });

  it("rejects bad input before it reaches KV", () => {
    expect(createNoteInput.safeParse({ account: "  ", text: "hi" }).success).toBe(false);
    expect(createNoteInput.safeParse({ account: "A", text: "hi", kind: "fax" }).success).toBe(false);
    expect(noteIdInput.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });
});
