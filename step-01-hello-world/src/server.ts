import { McpServer } from "@modelcontextprotocol/server";
import { greet, greetInput, greetOutput } from "./tools/greet";
import { getTime, getTimeInput, getTimeOutput, UnknownTimezoneError } from "./tools/get-time";

/**
 * Factory: builds a brand-new MCP server for ONE request.
 *
 * createMcpHandler calls this on every request, so nothing here outlives
 * the request. Tools are registered inside the factory, never at module level.
 */
export function createServer(): McpServer {
  const server = new McpServer({
    name: "learn-mcp-step-01",
    version: "0.1.0",
  });

  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Greet a person by name with a short, friendly welcome message. Use this when the user asks you to say hello to or welcome someone.",
      inputSchema: greetInput,
      outputSchema: greetOutput,
      // Reads nothing and changes nothing, so the client can run it freely.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    },
    async (input) => {
      const result = greet(input);
      return {
        content: [{ type: "text", text: result.greeting }],
        structuredContent: result,
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, optionally in a given IANA time zone (for example 'Asia/Karachi'). Without a time zone it returns UTC. Use this whenever the user asks what time or date it is somewhere.",
      inputSchema: getTimeInput,
      outputSchema: getTimeOutput,
      // Read-only, but not idempotent: the answer changes every second.
      annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    },
    async (input) => {
      try {
        const result = getTime(input);
        return {
          content: [{ type: "text", text: `It is ${result.local} (${result.timezone}).` }],
          structuredContent: result,
        };
      } catch (error) {
        // A recoverable error the model can read and fix, not a crash.
        if (error instanceof UnknownTimezoneError) {
          return { content: [{ type: "text", text: error.message }], isError: true };
        }
        throw error;
      }
    },
  );

  return server;
}
