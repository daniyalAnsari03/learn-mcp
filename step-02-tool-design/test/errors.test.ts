import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { InvalidCursorError, listNotes } from "../src/notes";
import { guard } from "../src/server";

const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

type ToolReply = { result: { content: { text: string }[]; isError?: boolean } };

async function callTool(name: string, args: Record<string, unknown>): Promise<ToolReply> {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args, _meta: META } }),
  });
  // Every error below is a normal 200 reply with isError: the call worked, the tool said no.
  expect(response.status).toBe(200);
  return (await response.json()) as ToolReply;
}

describe("recoverable errors", () => {
  it("says which field is wrong when the input is invalid", async () => {
    const reply = await callTool("create_note", { account: "", text: "hi", kind: "fax" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0]!.text).toContain("account");
    expect(reply.result.content[0]!.text).toContain("kind");
  });

  it("rejects an id that is not a UUID", async () => {
    const reply = await callTool("get_note", { id: "abc" });
    expect(reply.result.isError).toBe(true);
    expect(reply.result.content[0]!.text).toContain("UUID");
  });

  it("tells the model what to do when a note is not found", async () => {
    const missing = "3f2b8c1e-1111-4111-8111-111111111111";
    for (const tool of ["get_note", "delete_note"]) {
      const reply = await callTool(tool, { id: missing });
      expect(reply.result.isError).toBe(true);
      expect(reply.result.content[0]!.text).toContain(missing);
      expect(reply.result.content[0]!.text).toContain("list_notes");
    }
  });

  it("turns a rejected cursor into a clear InvalidCursorError", async () => {
    const brokenKv = { list: async () => { throw new Error("KV: bad cursor"); } } as unknown as KVNamespace;
    await expect(listNotes(brokenKv, { limit: 20, cursor: "made-up" })).rejects.toBeInstanceOf(InvalidCursorError);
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
