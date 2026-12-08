// Step 17: STRUCTURED LOGS and CUSTOM SPANS (book lesson 17.10, field guide F7).
//
// Every log line this server writes about a tool call is ONE JSON object, so
// Workers Logs can search and count it ("all errors of create_order today",
// "p95 duration per tool"). Every database transaction, queue send and
// Workflow call runs inside a custom span, so one trace shows where a slow
// call spent its time (book question: 8.5 s waiting for Neon?).
//
// WHAT A LOG LINE MAY HOLD (an allow-list, enforced by the types below):
//   ids (org, user, request, report, import), tool and method names, outcome,
//   error TYPE (a class name or a Postgres error code), durations, counts.
// NEVER: tool arguments or results, names, emails, CSV rows, SQL text or
//   values, tokens, secrets, error MESSAGES (a pg message can quote a row).
// The ids are opaque random ids, not personal data; an email never is one.

import { tracing } from "cloudflare:workers";

/** Every field a log line or span attribute may carry. Nothing else compiles. */
export type LogFields = {
  event: string;
  org_id?: string;
  user_id?: string;
  request_id?: string;
  tool?: string;
  method?: string;
  outcome?: string;
  error_type?: string;
  duration_ms?: number;
  db_binding?: string;
  read_only?: boolean;
  queue?: string;
  messages?: number;
  workflow?: string;
  report_id?: string;
  import_id?: string;
};

// Only these keys ever reach the log, even if a caller casts its way past the
// type: a defence for code written later by someone (or something) else.
const ALLOWED = new Set<string>([
  "event", "org_id", "user_id", "request_id", "tool", "method", "outcome", "error_type", "duration_ms",
  "db_binding", "read_only", "queue", "messages", "workflow", "report_id", "import_id",
]);

// Values are short ids, names and numbers. Anything longer is cut, and
// anything that looks like an email is replaced, in case an id field is ever
// filled with the wrong value.
const MAX_VALUE = 80;
const EMAIL = /[^\s@]+@[^\s@]+\.[^\s@]+/;

/** The JSON object that is logged: allowed keys only, values checked. */
export function logRecord(fields: LogFields, level: "info" | "warn" | "error" = "info"): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = { level };
  for (const [key, value] of Object.entries(fields)) {
    if (!ALLOWED.has(key) || value === undefined || value === null) continue;
    if (typeof value === "number" || typeof value === "boolean") out[key] = value;
    else {
      const s = String(value);
      out[key] = EMAIL.test(s) ? "[redacted]" : s.slice(0, MAX_VALUE);
    }
  }
  return out;
}

/** Writes one structured log line. Workers Logs indexes each JSON field. */
export function logEvent(fields: LogFields, level: "info" | "warn" | "error" = "info"): void {
  const line = JSON.stringify(logRecord(fields, level));
  if (level === "error") console.error(line);
  else if (level === "warn") console.warn(line);
  else console.log(line);
}

/**
 * The error TYPE only, never its message: a Postgres SQLSTATE code such as
 * 23505 when there is one, else the class name (TypeError, OrderInputError).
 */
export function errorType(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return `pg_${code}`;
  if (error instanceof Error) return error.name || "Error";
  return typeof error;
}

type SpanAttributes = Record<string, string | number | boolean | undefined>;

/**
 * Runs `fn` inside a custom span named `name` (shown in the trace of the
 * request in the Cloudflare dashboard). The span ends when `fn` settles; an
 * error is recorded on it and thrown on unchanged. When tracing is off (tests,
 * `wrangler dev`, an unsampled request), `fn` simply runs.
 */
export async function withSpan<T>(name: string, attributes: SpanAttributes, fn: () => Promise<T>): Promise<T> {
  if (!tracing || typeof tracing.enterSpan !== "function") return fn();
  return tracing.enterSpan(name, async (span) => {
    for (const [key, value] of Object.entries(attributes)) if (value !== undefined) span.setAttribute(key, value);
    try {
      return await fn();
    } catch (error) {
      span.setAttribute("error.type", errorType(error));
      throw error;
    }
  });
}
