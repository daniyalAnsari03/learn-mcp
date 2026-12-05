import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { createNote, createNoteInput, deleteNote, getNote, InvalidCursorError, listNotes, noteIdInput } from "../src/notes";
import { guard } from "../src/server";

// The notes logic, run against the local KV that the test runtime provides.
const alice = { orgId: "orgA", userId: "alice" };

describe("notes", () => {
  it("creates a note and reads it back by id", async () => {
    const note = await createNote(env.NOTES, alice, { account: "Karachi Foods", kind: "call", text: "Wants a price list on Friday." });
    expect(await getNote(env.NOTES, alice, { id: note.id })).toEqual(note);
  });

  it("stores the note under org:<orgId>:user:<userId>:note:<id>", async () => {
    const note = await createNote(env.NOTES, alice, { account: "Key Check", kind: "other", text: "x" });
    const keys = await env.NOTES.list({ prefix: "org:orgA:user:alice:note:" });
    expect(keys.keys.map((k) => k.name)).toContain(`org:orgA:user:alice:note:${note.id}`);
  });

  it("lists notes with a short preview, not the full text", async () => {
    const note = await createNote(env.NOTES, alice, { account: "Lahore Traders", kind: "email", text: "x".repeat(500) });
    const { notes } = await listNotes(env.NOTES, alice, { limit: 50 });
    const found = notes.find((n) => n.id === note.id);
    expect(found).toMatchObject({ account: "Lahore Traders", kind: "email" });
    expect(found!.preview.length).toBe(80);
  });

  it("deletes a note, and says false for a note that is not there", async () => {
    const note = await createNote(env.NOTES, alice, { account: "Hyderabad Mart", kind: "other", text: "Remove me." });
    expect(await deleteNote(env.NOTES, alice, { id: note.id })).toBe(true);
    expect(await getNote(env.NOTES, alice, { id: note.id })).toBeNull();
    expect(await deleteNote(env.NOTES, alice, { id: note.id })).toBe(false);
  });

  it("rejects bad input before it reaches KV", () => {
    expect(createNoteInput.safeParse({ account: "  ", text: "hi" }).success).toBe(false);
    expect(createNoteInput.safeParse({ account: "A", text: "hi", kind: "fax" }).success).toBe(false);
    expect(noteIdInput.safeParse({ id: "not-a-uuid" }).success).toBe(false);
  });

  it("turns a rejected cursor into a clear InvalidCursorError", async () => {
    const brokenKv = { list: async () => { throw new Error("KV: bad cursor"); } } as unknown as KVNamespace;
    await expect(listNotes(brokenKv, alice, { limit: 20, cursor: "made-up" })).rejects.toBeInstanceOf(InvalidCursorError);
  });

  it("hides storage failure details from the model", async () => {
    const result = await guard("create_note", async () => {
      throw new Error("secret internal detail");
    });
    expect(result).toMatchObject({ isError: true });
    const text = JSON.stringify(result);
    expect(text).toContain("create_note did nothing");
    expect(text).not.toContain("secret internal detail");
  });
});
