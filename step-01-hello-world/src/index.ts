import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created ONCE when the Worker starts. It holds no request data: it only
// remembers the factory, and calls it to build a fresh server per request.
const handler = createMcpHandler(createServer, { route: "/mcp" });

export default {
  fetch(request, env, ctx) {
    return handler(request, env, ctx);
  },
} satisfies ExportedHandler<Env>;
