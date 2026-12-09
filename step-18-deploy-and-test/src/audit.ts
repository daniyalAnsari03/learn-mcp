// Step 16: the AUDIT LOG (who called which tool, when, with what result).
//
// Plain TypeScript over a Queryable: the caller (tool-guard.ts) runs it inside
// forTenant, so row-level security and the company from the verified token
// apply like everywhere else. What is stored is deliberately small:
//   company, user, request id, tool name, outcome word, duration.
// NEVER the arguments, results, tokens, emails or other personal data: an
// audit log is read by more people than the data itself, so it must not
// become a second copy of the data.

import { z } from "zod";
import type { Queryable } from "./db";
import { assertSafeId } from "./tenant";

export const AUDIT_OUTCOMES = ["ok", "error", "refused", "confirmation_needed", "rate_limited", "task_started"] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export type AuditEntry = { userId: string; requestId: string; tool: string; outcome: AuditOutcome; durationMs: number };

/** A tool name we store. Anything else (an unknown or odd name) is stored as "unknown_tool". */
const TOOL_NAME = /^[a-z0-9_]{1,64}$/;

export async function recordAudit(db: Queryable, orgId: string, e: AuditEntry): Promise<void> {
  await db.query("INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, $2, $3, $4, $5, $6)", [
    assertSafeId("orgId", orgId),
    assertSafeId("userId", e.userId),
    e.requestId.slice(0, 64),
    TOOL_NAME.test(e.tool) ? e.tool : "unknown_tool",
    e.outcome,
    Math.max(0, Math.round(e.durationMs)),
  ]);
}

export const listAuditInput = z.object({
  limit: z.number().int().min(1).max(50).optional().describe("How many entries, newest first (1 to 50, default 20)."),
  tool: z
    .string()
    .regex(TOOL_NAME, "tool is a tool name such as remove_member")
    .optional()
    .describe("Only calls of this tool, e.g. remove_member."),
});
export type ListAuditInput = z.output<typeof listAuditInput>;

export const listAuditOutput = z.object({
  entries: z.array(
    z.object({
      at: z.string().describe("When (UTC, ISO 8601)."),
      user_id: z.string().describe("Who called it (user id)."),
      tool: z.string(),
      outcome: z.enum(AUDIT_OUTCOMES),
      duration_ms: z.number(),
    }),
  ),
});
export type ListAuditResult = z.output<typeof listAuditOutput>;

export async function listAudit(db: Queryable, orgId: string, input: ListAuditInput): Promise<ListAuditResult> {
  const company = assertSafeId("orgId", orgId);
  const { rows } = await db.query(
    `SELECT to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at, user_id, tool, outcome, duration_ms
       FROM audit_log
      WHERE org_id = $1 AND ($2::text IS NULL OR tool = $2)
      ORDER BY at DESC, seq DESC
      LIMIT $3`,
    [company, input.tool ?? null, input.limit ?? 20],
  );
  return { entries: rows as ListAuditResult["entries"] };
}

export function auditAsText(r: ListAuditResult): string {
  if (r.entries.length === 0) return "No tool calls recorded yet.";
  return `${r.entries.length} tool call(s), newest first:\n${r.entries.map((e) => `- ${e.at} ${e.tool} by ${e.user_id}: ${e.outcome} (${e.duration_ms} ms)`).join("\n")}`;
}
