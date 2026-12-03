// ⚠️ A DELIBERATELY BAD tool, kept only for the comparison in TOOL-DESIGN.md.
// It is never registered on the live server (src/server.ts does not import it),
// so no client ever sees it. Compare it with the four tools in src/server.ts.

import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

export function registerBadNotesTool(server: McpServer, kv: KVNamespace): void {
  server.registerTool(
    // Bad: a vague name. "notes" matches almost any request, and says nothing
    // about what the tool does.
    "notes",
    {
      // Bad: no title and no description, so the model must guess from the name.
      // Bad: a loose schema. Any string is an "action", "data" can be anything,
      // and nothing has limits or .describe() text.
      inputSchema: z.object({
        action: z.string(),
        data: z.record(z.string(), z.unknown()).optional(),
      }),
      // Bad: no annotations. One tool both reads and deletes, so a host cannot
      // tell whether it is safe to run without asking.
    },
    async ({ action, data }) => {
      // Bad: the model has to guess magic words like "add" or "remove".
      if (action === "add") {
        const id = crypto.randomUUID();
        await kv.put(`note:${id}`, JSON.stringify(data));
        return { content: [{ type: "text", text: "ok" }] }; // Bad: no id returned.
      }
      if (action === "remove") {
        await kv.delete(`note:${String(data?.id)}`);
        return { content: [{ type: "text", text: "ok" }] }; // Bad: "ok" even if nothing was there.
      }
      // Bad: an opaque error with no hint about what would work.
      throw new Error("bad action");
    },
  );
}
