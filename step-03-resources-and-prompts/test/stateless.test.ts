import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The 2026-07-28 spec has no handshake: every request carries its own
// protocol version and client info in _meta, plus the Mcp-Method header.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

async function callTool(id: number, name: string, args: Record<string, unknown>) {
  const response = await exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A direct in-runtime fetch sends no Host header, and the handler
      // rejects requests without one (DNS-rebinding protection).
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": name,
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args, _meta: META },
    }),
  });
  expect(response.status).toBe(200);
  return (await response.json()) as { id: number; result: { content: { text: string }[]; structuredContent?: Record<string, unknown>; isError?: boolean } };
}

describe("tools/list", () => {
  it("marks the read tools read-only and delete_note destructive, with an output schema on each", async () => {
    const response = await exports.default.fetch("http://localhost/mcp", {
      method: "POST",
      headers: {
        Host: "localhost",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        "MCP-Protocol-Version": "2026-07-28",
        "Mcp-Method": "tools/list",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: { _meta: META } }),
    });
    expect(response.status).toBe(200);
    type ToolInfo = { name: string; outputSchema?: unknown; annotations: { readOnlyHint?: boolean; destructiveHint?: boolean } };
    const { result } = (await response.json()) as { result: { tools: ToolInfo[] } };
    const byName = Object.fromEntries(result.tools.map((t) => [t.name, t]));

    expect(Object.keys(byName).sort()).toEqual(["create_note", "delete_note", "get_note", "list_notes"]);
    expect(byName.list_notes!.annotations.readOnlyHint).toBe(true);
    expect(byName.get_note!.annotations.readOnlyHint).toBe(true);
    expect(byName.create_note!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    expect(byName.delete_note!.annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    for (const tool of result.tools) expect(tool.outputSchema).toBeDefined();
  });
});

describe("stateless /mcp", () => {
  it("keeps 20 notes created at once, each readable by a separate request", async () => {
    const accounts = Array.from({ length: 20 }, (_, i) => `Account ${i}`);

    // Fire all 20 creates at once: each one may hit a fresh server.
    const created = await Promise.all(
      accounts.map((account, i) => callTool(i, "create_note", { account, kind: "call", text: `Note for ${account}` })),
    );

    for (const [i, reply] of created.entries()) {
      expect(reply.id).toBe(i);
      const note = reply.result.structuredContent as { id: string };

      // A NEW request reads it back: the note came from KV, not memory.
      const read = await callTool(100 + i, "get_note", { id: note.id });
      expect(read.result.structuredContent).toMatchObject({ account: accounts[i], text: `Note for ${accounts[i]}` });
    }
  });
});
