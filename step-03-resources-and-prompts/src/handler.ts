import { createMcpHandler } from "agents/mcp/server";
import { createServer } from "./server";

// Created ONCE when the Worker starts. It keeps no notes or user data: it
// remembers the factory, and calls it to build a fresh server per request.
// The only thing it tracks is which subscriptions/listen streams are open.
//
// When a tool creates or deletes a note, the server calls onNotesChanged, and
// we publish notifications/resources/list_changed with the handler's notify
// controls. That only reaches clients holding a subscriptions/listen stream
// open on THIS handler, in this same Worker instance. A client on another
// instance doesn't hear it, which is fine: it sees the new list the next time
// it calls resources/list, because the list is always read from KV.
export const handler = createMcpHandler(
  () => createServer({ onNotesChanged: () => handler.notify.resourcesChanged() }),
  { route: "/mcp" },
);
