import { exports } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { handler } from "../src/handler";
import { summarizeNotesArgs, summarizeNotesText } from "../src/notes";

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

/** Sends one JSON-RPC request to /mcp and returns the parsed reply. */
async function rpc(method: string, params: Record<string, unknown> = {}, name?: string) {
  const headers: Record<string, string> = {
    Host: "localhost",
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  // tools/call and prompts/get name the tool or prompt; resources/read names the URI.
  const mcpName = name ?? (typeof params.uri === "string" ? params.uri : undefined);
  if (mcpName) headers["Mcp-Name"] = mcpName;
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
  expect(response.status).toBe(200);
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return (await response.json()) as { result?: any; error?: { code: number; message: string } };
}

async function createNote(account: string, text: string) {
  const reply = await rpc("tools/call", { name: "create_note", arguments: { account, kind: "meeting", text } }, "create_note");
  return reply.result.structuredContent as { id: string };
}

describe("resources", () => {
  it("offers the note://{id} resource template", async () => {
    const { result } = await rpc("resources/templates/list");
    const template = result.resourceTemplates.find((t: { uriTemplate: string }) => t.uriTemplate === "note://{id}");
    expect(template).toMatchObject({ name: "note", mimeType: "text/plain" });
  });

  it("lists each note as a resource and reads its text back", async () => {
    const note = await createNote("Quetta Dry Fruits", "Wants 20 cartons before the 15th.");
    const listed = await rpc("resources/list");
    const entry = listed.result.resources.find((r: { uri: string }) => r.uri === `note://${note.id}`);
    expect(entry.name).toContain("Quetta Dry Fruits");
    expect(listed.result.cacheScope).toBe("private");

    const read = await rpc("resources/read", { uri: `note://${note.id}` });
    expect(read.result.contents).toEqual([
      { uri: `note://${note.id}`, mimeType: "text/plain", text: "Wants 20 cartons before the 15th." },
    ]);
    expect(read.result.cacheScope).toBe("private");
  });

  it("returns a not-found error for a deleted note and for an id that is not a UUID", async () => {
    const note = await createNote("Sukkur Rice Mills", "Delete me.");
    await rpc("tools/call", { name: "delete_note", arguments: { id: note.id } }, "delete_note");

    const gone = await rpc("resources/read", { uri: `note://${note.id}` });
    expect(gone.error?.message).toContain("deleted");
    const bad = await rpc("resources/read", { uri: "note://not-a-uuid" });
    expect(bad.error?.message).toContain("UUID");
    // A path-like URI doesn't even match note://{id}, so it never reaches KV.
    const odd = await rpc("resources/read", { uri: "note://../../etc" });
    expect(odd.error?.message).toContain("not found");
  });
});

describe("summarize_notes prompt", () => {
  it("is listed with one optional tag argument", async () => {
    const { result } = await rpc("prompts/list");
    const prompt = result.prompts.find((p: { name: string }) => p.name === "summarize_notes");
    expect(prompt.arguments).toEqual([expect.objectContaining({ name: "tag", required: false })]);
  });

  it("tells the model to use the notes tools and resources, and to filter by tag", async () => {
    const { result } = await rpc("prompts/get", { name: "summarize_notes", arguments: { tag: "Karachi Foods" } }, "summarize_notes");
    const text: string = result.messages[0].content.text;
    expect(result.messages[0].role).toBe("user");
    expect(text).toContain("list_notes");
    expect(text).toContain("get_note");
    expect(text).toContain("note://");
    expect(text).toContain('"Karachi Foods"');
  });

  it("works without a tag, and limits the summary to the last 7 days", () => {
    const text = summarizeNotesText({}, new Date("2026-12-10T12:00:00Z"));
    expect(text).toContain("2026-12-03");
    expect(text).toContain("Include every account");
    expect(summarizeNotesArgs.safeParse({ tag: "x".repeat(101) }).success).toBe(false);
  });
});

describe("list-changed notification", () => {
  it("opens a subscriptions/listen stream and acknowledges it", async () => {
    const listen = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "subscriptions/listen",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: "listen-1",
        method: "subscriptions/listen",
        params: { notifications: { resourcesListChanged: true }, _meta: META },
      }),
    });
    expect(listen.headers.get("content-type")).toContain("text/event-stream");
    const reader = listen.body!.getReader();
    const decoder = new TextDecoder();
    let seen = "";
    while (!seen.includes("notifications/subscriptions/acknowledged")) {
      const { value, done } = await reader.read();
      if (done) break;
      seen += decoder.decode(value, { stream: true });
    }
    expect(seen).toContain('"resourcesListChanged":true');
    await reader.cancel();
  });

  // The test runtime won't let one request write to a stream another request
  // opened, so here we watch the handler's notify control instead (it feeds
  // every open listen stream). The full stream was checked by hand with two
  // curl commands against npm run dev.
  it("sends resources list_changed when a note is created or deleted", async () => {
    const notify = vi.spyOn(handler.notify, "resourcesChanged");
    try {
      const note = await createNote("Multan Mangoes", "Asked about the new season's prices.");
      expect(notify).toHaveBeenCalledTimes(1);
      await rpc("tools/call", { name: "delete_note", arguments: { id: note.id } }, "delete_note");
      expect(notify).toHaveBeenCalledTimes(2);
      // A failed delete changes nothing, so it sends nothing.
      await rpc("tools/call", { name: "delete_note", arguments: { id: note.id } }, "delete_note");
      expect(notify).toHaveBeenCalledTimes(2);
    } finally {
      notify.mockRestore();
    }
  });
});
