// Step 15: the MCP Events extension (io.modelcontextprotocol/events) on this
// server. The MCP SDK we use (v2.4.0) has no Events support yet, so this file
// adds it by hand, like tasks.ts does for Tasks: the capability and the
// request handlers.
//
//   events/list         -> the two events, their payload schemas and delivery modes
//   events/poll         -> the caller's company's events after a cursor (POLL mode)
//   events/subscribe    -> a webhook subscription for the caller (WEBHOOK mode, what ChatGPT supports)
//   events/unsubscribe  -> removes it
//   events/stream       -> refused with Unsupported: PUSH needs a request kept
//                          open for as long as the subscription lives, and this
//                          server is a stateless Worker. Poll or webhook instead.
//
// The company comes ONLY from the verified token (the tenant context the
// backend was built with). No method takes a company or user id: every event
// read is filtered by the caller's company and row-level security, and every
// subscription is stored in the caller's own Durable Object.

import { z } from "zod";
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { EVENTS_EXTENSION, EventInputError, eventDescriptors, pollInput, type PollInput, type PollResult } from "./events";

// The extension's own error codes (spec: Error Handling).
export const EVENT_ERRORS = { NotFound: -32023, Forbidden: -32024, ResourceExhausted: -32025, Unsupported: -32026, CallbackEndpointError: -32027 } as const;

export const subscribeParams = z.object({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.object({ mode: z.literal("webhook"), url: z.string().max(500), secret: z.string().max(200) }),
  cursor: z.string().max(40).nullable().optional(),
  maxAgeMs: z.number().int().min(0).optional(),
  ttlMs: z.number().int().min(1).nullable().optional(),
});
export type SubscribeParams = z.output<typeof subscribeParams>;

export const unsubscribeParams = z.object({
  name: z.string().max(100),
  arguments: z.record(z.string(), z.unknown()).optional(),
  delivery: z.object({ url: z.string().max(500) }),
});
export type UnsubscribeParams = z.output<typeof unsubscribeParams>;

/** Problems the backend reports, mapped to the spec's errors below. */
export class EventsError extends Error {
  constructor(
    readonly kind: "invalid" | "not_found" | "limit" | "endpoint" | "scope",
    message: string,
    readonly data?: Record<string, unknown>,
  ) {
    super(message);
  }
}

/** What the handlers need for ONE request (built in server.ts from the verified tenant context). */
export type EventsBackend = {
  poll(input: PollInput): Promise<PollResult>;
  subscribe(params: SubscribeParams): Promise<{ id: string; refreshBefore: string; cursor: string; truncated: boolean }>;
  unsubscribe(params: UnsubscribeParams): Promise<void>;
};

function toProtocolError(error: unknown): unknown {
  if (error instanceof EventInputError) {
    return error.code === "not_found"
      ? new ProtocolError(EVENT_ERRORS.NotFound, error.message, { kind: "event" })
      : new ProtocolError(ProtocolErrorCode.InvalidParams, error.message);
  }
  if (error instanceof EventsError) {
    if (error.kind === "invalid") return new ProtocolError(ProtocolErrorCode.InvalidParams, error.message, error.data);
    if (error.kind === "not_found") return new ProtocolError(EVENT_ERRORS.NotFound, error.message, error.data);
    if (error.kind === "limit") return new ProtocolError(EVENT_ERRORS.ResourceExhausted, error.message, error.data);
    // Step 16: the token lacks the scope this method needs.
    if (error.kind === "scope") return new ProtocolError(EVENT_ERRORS.Forbidden, error.message, error.data);
    return new ProtocolError(EVENT_ERRORS.CallbackEndpointError, error.message, error.data);
  }
  return error;
}

async function mapped<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    throw toProtocolError(error);
  }
}

/** Adds the Events extension to this request's server. */
export function attachEvents(mcp: McpServer, backend: EventsBackend): void {
  const server = mcp.server;

  // The list depends on nothing about the caller (same two events for everyone).
  server.setRequestHandler("events/list", { params: z.object({ cursor: z.string().optional() }) }, async () => ({ events: eventDescriptors() }));

  server.setRequestHandler("events/poll", { params: pollInput }, async (params) => mapped(() => backend.poll(params)));

  server.setRequestHandler("events/subscribe", { params: subscribeParams }, async (params) => mapped(() => backend.subscribe(params)));

  server.setRequestHandler("events/unsubscribe", { params: unsubscribeParams }, async (params) => {
    await mapped(() => backend.unsubscribe(params));
    return {};
  });

  server.setRequestHandler("events/stream", { params: z.object({ name: z.string().max(100) }).loose() }, async () => {
    throw new ProtocolError(EVENT_ERRORS.Unsupported, "Push delivery (events/stream) is not offered by this server. Use events/poll, or events/subscribe with a webhook.", {
      feature: "push",
    });
  });

  server.registerCapabilities({ extensions: { [EVENTS_EXTENSION]: {} } });
}
