import { exports } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

// The 2026-07-28 spec has no handshake: every request carries its own
// protocol version and client info in _meta, plus the Mcp-Method header.
const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

function callGreet(id: number, name: string): Promise<Response> {
  return exports.default.fetch("http://localhost/mcp", {
    method: "POST",
    headers: {
      // A direct in-runtime fetch sends no Host header, and the handler
      // rejects requests without one (DNS-rebinding protection).
      Host: "localhost",
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      "MCP-Protocol-Version": "2026-07-28",
      "Mcp-Method": "tools/call",
      "Mcp-Name": "greet",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name: "greet", arguments: { name }, _meta: META },
    }),
  });
}

type GreetReply = { id: number; result: { structuredContent: { greeting: string } } };

describe("stateless /mcp", () => {
  it("answers 20 concurrent greet calls, each with its own name", async () => {
    const names = Array.from({ length: 20 }, (_, i) => `User${i}`);

    // Fire all 20 at once, so a shared server would mix them up.
    const responses = await Promise.all(names.map((name, i) => callGreet(i, name)));

    for (const [i, response] of responses.entries()) {
      expect(response.status).toBe(200);
      const body = (await response.json()) as GreetReply;
      expect(body.id).toBe(i);
      expect(body.result.structuredContent.greeting).toContain(`Hello, ${names[i]}!`);
      // No other caller's name may leak into this answer.
      for (const other of names) {
        if (other !== names[i]) expect(body.result.structuredContent.greeting).not.toContain(`${other}!`);
      }
    }
  });
});
