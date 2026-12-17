// Step 14: the MCP Tasks extension (io.modelcontextprotocol/tasks, schema
// 2026-07-28), on top of the step 13 sales-report Workflow.
//
//   tools/call generate_sales_report  -> { resultType: "task", taskId, status: "working", ... }
//   tasks/get    { taskId }           -> the task: working | input_required | completed | cancelled
//   tasks/update { taskId, inputResponses } -> the user's answer to the size question
//   tasks/cancel { taskId }           -> the report is cancelled and its Workflow run terminated
//
// A TASK ID IS A REPORT ID IS A WORKFLOW INSTANCE ID. Nothing about a task is
// kept in the Worker's memory: every tasks/* call reads the report row in Neon
// (and the run's status from Cloudflare), so any copy of the Worker can answer.
//
// OWNERSHIP: every tasks/* call loads the task through findReport() for the
// caller's company (org_id + row-level security) AND the caller's own user.
// Another company's task id, or a colleague's, is "Task not found", exactly
// like an id that never existed (the spec's -32602).
//
// The MCP SDK we use (v2.4.0) has no Tasks support yet, so this file adds it
// by hand: three request handlers, the capability, and a small wrapper around
// tools/call (see attachTasks). Plain mapping functions are kept separate so
// they are easy to test.

import { z } from "zod";
import { ProtocolError, ProtocolErrorCode, type McpServer } from "@modelcontextprotocol/server";
import { confirmationRequest, reportStatusAsText, reportStatusOf, type ReportRow, type RunInfo } from "./reports";

export const TASKS_EXTENSION = "io.modelcontextprotocol/tasks";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
/** How often a client should poll tasks/get. */
export const POLL_INTERVAL_MS = 3000;

/**
 * Did the client declare the Tasks extension on THIS request? A task may only
 * be returned if so. `envelope` is the request's _meta envelope: the SDK lifts
 * the reserved io.modelcontextprotocol/* keys out of params._meta before any
 * handler runs and hands them over as ctx.mcpReq.envelope.
 */
export function clientDeclaresTasks(envelope: unknown): boolean {
  const caps = (envelope as Record<string, unknown> | undefined)?.[CLIENT_CAPABILITIES] as { extensions?: Record<string, unknown> } | undefined;
  return caps?.extensions?.[TASKS_EXTENSION] !== undefined;
}

export type TaskStatus = "working" | "input_required" | "completed" | "failed" | "cancelled";

/** A CallToolResult, as the original tools/call would have returned it. */
type ToolResult = { content: { type: "text"; text: string }[]; structuredContent?: unknown; isError?: boolean };

export type DetailedTask = {
  taskId: string;
  status: TaskStatus;
  statusMessage?: string;
  createdAt: string;
  lastUpdatedAt: string;
  /** null: the task is kept as long as the report row (no expiry). */
  ttlMs: number | null;
  pollIntervalMs: number;
  inputRequests?: Record<string, ReturnType<typeof confirmationRequest>>;
  result?: ToolResult;
};

/**
 * The report row (and its run) as a task. Mapping:
 *   running                      -> working (statusMessage = the stage, e.g. "reading orders (page 2)")
 *   confirming                   -> input_required, with the elicitation form as inputRequests
 *   awaiting_approval, published -> completed, result = the saved report
 *   refused, expired, failed     -> completed with isError (the spec keeps "failed" for JSON-RPC errors)
 *   cancelled                    -> cancelled
 */
export function taskOf(row: ReportRow, run: RunInfo, userId: string): DetailedTask {
  const s = reportStatusOf(row, run, userId);
  const base = { taskId: row.report_id, createdAt: row.started_at, lastUpdatedAt: row.updated_at, ttlMs: null, pollIntervalMs: POLL_INTERVAL_MS };
  switch (s.status) {
    case "running":
      return { ...base, status: "working", statusMessage: s.stage };
    case "confirming":
      return {
        ...base,
        status: "input_required",
        statusMessage: "Waiting for you to confirm the size of the report.",
        inputRequests: row.input_key ? { [row.input_key]: confirmationRequest(row) } : {},
      };
    case "cancelled":
      return { ...base, status: "cancelled", statusMessage: s.error ?? "Cancelled." };
    case "awaiting_approval":
    case "published":
      return { ...base, status: "completed", statusMessage: s.stage, result: { content: [{ type: "text", text: reportStatusAsText(s) }], structuredContent: s } };
    default:
      return { ...base, status: "completed", statusMessage: s.status, result: { content: [{ type: "text", text: reportStatusAsText(s) }], structuredContent: s, isError: true } };
  }
}

/** The answer to the size question, from tasks/update's inputResponses. Only an explicit accept with confirm: true runs the report. */
export function answerFrom(inputResponses: Record<string, unknown>, key: string): boolean | null {
  const response = inputResponses[key] as { action?: unknown; content?: { confirm?: unknown } } | undefined;
  if (!response) return null; // not an answer to the open question: ignored
  return response.action === "accept" && response.content?.confirm === true;
}

// ---------------------------------------------------------------- wiring into the MCP server

/** What the task handlers need for ONE request (built in server.ts from the verified tenant context). */
export type TaskBackend = {
  /** The caller's OWN task (company + user), or null. Never another company's or a colleague's. */
  load(taskId: string): Promise<{ row: ReportRow; run: RunInfo } | null>;
  /** Sends the user's answer to the run. */
  answer(row: ReportRow, confirmed: boolean): Promise<void>;
  /** Cancels the report and terminates its run. */
  cancel(row: ReportRow): Promise<void>;
  /** Starts generate_sales_report as a task and returns the new task, or a tool error result. */
  start(args: unknown): Promise<DetailedTask | ToolResult>;
  userId: string;
};

const taskIdParams = z.object({ taskId: z.string().min(1).max(100) });

/** What we read from the SDK's per-request context (ctx.mcpReq). */
type RequestCtx = { mcpReq?: { envelope?: unknown; inputResponses?: Record<string, unknown> } };
const envelopeOf = (ctx: unknown) => (ctx as RequestCtx | undefined)?.mcpReq?.envelope;

function notFound(): ProtocolError {
  return new ProtocolError(ProtocolErrorCode.InvalidParams, "Failed to retrieve task: Task not found");
}

function requireTasks(ctx: unknown): void {
  if (!clientDeclaresTasks(envelopeOf(ctx))) {
    throw new ProtocolError(ProtocolErrorCode.MissingRequiredClientCapability, "This method needs the Tasks extension.", {
      requiredCapabilities: { extensions: { [TASKS_EXTENSION]: {} } },
    });
  }
}

type Handler = (request: { params?: { name?: string; arguments?: unknown } }, ctx: unknown) => Promise<unknown>;

/**
 * Adds the Tasks extension to this request's server. Call it AFTER every tool
 * is registered. `taskTool` is the one tool that may run as a task.
 */
export function attachTasks(mcp: McpServer, taskTool: string, backend: TaskBackend): void {
  const server = mcp.server;

  // 1. tools/call: for a client that declared Tasks on this request, the
  //    task tool returns a task handle at once. Every other call (and every
  //    client without Tasks) goes to the normal tools/call handler unchanged.
  //    The SDK keeps its handlers in a private map; we wrap the existing one
  //    because v2.4.0 offers no public hook for task results.
  const handlers = (server as unknown as { _requestHandlers: Map<string, Handler> })._requestHandlers;
  const toolsCall = handlers.get("tools/call");
  if (!toolsCall) throw new Error("attachTasks must run after the tools are registered");
  handlers.set("tools/call", async (request, ctx) => {
    if (request.params?.name !== taskTool || !clientDeclaresTasks(envelopeOf(ctx))) return toolsCall(request, ctx);
    const started = await backend.start(request.params.arguments ?? {});
    // A refusal (not an admin, a future year, ...) is an ordinary tool error, not a task.
    if ("content" in started) return started;
    return { resultType: "task", ...started };
  });

  // 2. tasks/get: the task, for its owner only.
  server.setRequestHandler("tasks/get", { params: taskIdParams }, async (params, ctx) => {
    requireTasks(ctx);
    const found = await backend.load(params.taskId);
    if (!found) throw notFound();
    return taskOf(found.row, found.run, backend.userId);
  });

  // 3. tasks/update: the answer to the open size question. Keys that do not
  //    match the open question are ignored, as the spec says. Like
  //    _meta's envelope, the SDK lifts inputResponses out of params and hands
  //    them over as ctx.mcpReq.inputResponses (malformed entries dropped).
  server.setRequestHandler("tasks/update", { params: taskIdParams }, async (params, ctx) => {
    requireTasks(ctx);
    const found = await backend.load(params.taskId);
    if (!found) throw notFound();
    const { row } = found;
    if (row.status === "confirming" && row.input_key) {
      const confirmed = answerFrom((ctx as RequestCtx).mcpReq?.inputResponses ?? {}, row.input_key);
      if (confirmed !== null) await backend.answer(row, confirmed);
    }
    return {};
  });

  // 4. tasks/cancel: cancels the report and terminates its Workflow run.
  //    Cancelling a task that has already finished changes nothing.
  server.setRequestHandler("tasks/cancel", { params: taskIdParams }, async (params, ctx) => {
    requireTasks(ctx);
    const found = await backend.load(params.taskId);
    if (!found) throw notFound();
    if (found.row.status === "running" || found.row.status === "confirming") await backend.cancel(found.row);
    return {};
  });

  server.registerCapabilities({ extensions: { [TASKS_EXTENSION]: {} } });
}
