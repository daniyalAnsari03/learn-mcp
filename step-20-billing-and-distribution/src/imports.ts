// Step 12: bulk order imports. Plain TypeScript, like orders.ts: no
// Cloudflare bindings here. The tool (server.ts) and the queue consumer
// (import-queue.ts) are the edges that pass in a database, a membership store
// and a way to send messages.
//
// The flow:
//   1. bulk_import_orders: parseOrdersCsv() checks the header and the size
//      limits, startImport() records ONE imports row for the caller's company,
//      buildImportMessages() splits the rows into batches of 50, each wrapped
//      in the tenant envelope (orgId, userId, requestId from the verified
//      token), and the tool sends them to the queue and answers at once.
//   2. The queue consumer, for EACH message: re-checks in the auth database
//      that the user who started the import is STILL an admin of that
//      company (refusing the import if not), then processImportBatch() writes
//      the rows through the tenant router, so row-level security applies.
//   3. get_import_status reads the counts back from Neon.
//
// The company ONLY ever comes from the envelope (and, before that, from the
// verified token). The CSV has no company column: a header that tries to add
// one is refused.

import { z } from "zod";
import { confirmationFields } from "./confirm";
import type { Queryable } from "./db";
import { createOrder, OrderInputError, todayUtc } from "./orders";
import { assertSafeId, isAdmin, logPrefix, tenantEnvelopeSchema, type MembershipStore, type TenantEnvelope } from "./tenant";

// ---------------------------------------------------------------- limits

/** Rows per queue message. 50 short rows are a few KB, far below the 128 KB message limit. */
export const BATCH_SIZE = 50;
/** At most this many data rows per import. The CSV travels inside the tool call, so it passes through the model's context. */
export const MAX_ROWS = 1000;
/** At most this many characters of CSV text. */
export const MAX_CSV_CHARS = 100_000;
/** A single line longer than this is refused (a normal row is about 30 characters). */
const MAX_LINE_CHARS = 200;
export const MAX_QUANTITY = 10_000;

/** The columns of an import file, in any order. Nothing else is allowed. */
export const CSV_COLUMNS = ["order_date", "customer_id", "product_id", "quantity"] as const;
type Column = (typeof CSV_COLUMNS)[number];

// ---------------------------------------------------------------- the tool's input

export const bulkImportInput = z.object({
  csv: z
    .string()
    .min(1)
    .max(MAX_CSV_CHARS)
    .describe(
      `The orders as CSV text. First line is the header: order_date,customer_id,product_id,quantity (any order, no other columns). Then one order per line, e.g. 2026-11-03,1,4,12. order_date is YYYY-MM-DD and not in the future; customer_id and product_id are the company's own ids (get_sales_summary); quantity is 1 to ${MAX_QUANTITY}. At most ${MAX_ROWS} rows and ${MAX_CSV_CHARS} characters.`,
    ),
  // Step 16: an import is confirmed by the user (confirm.ts).
  ...confirmationFields,
});

export const bulkImportOutput = z.object({
  import_id: z.string().describe("Pass this to get_import_status to see progress, rows done and rows failed."),
  status: z.literal("queued"),
  rows_queued: z.number(),
  batches: z.number(),
});
export type BulkImportResult = z.output<typeof bulkImportOutput>;

/** A problem with the file as a whole (header, size). The tool shows it as a recoverable error; nothing was imported. */
export class ImportInputError extends Error {}

// ---------------------------------------------------------------- CSV

/** One data row, kept as TEXT: the consumer validates it, so a bad row fails alone instead of failing the whole file. */
export type CsvRow = { line: number } & Record<Column, string>;

/** Splits one CSV line. Handles "quoted, cells" and "" inside quotes. */
function splitCsvLine(line: string, lineNo: number): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && cell.trim() === "") {
      quoted = true;
      cell = "";
    } else if (ch === ",") {
      cells.push(cell.trim());
      cell = "";
    } else cell += ch;
  }
  if (quoted) throw new ImportInputError(`Line ${lineNo} has a quote that is never closed. A cell may not span several lines.`);
  cells.push(cell.trim());
  return cells;
}

/**
 * Checks the header and the size limits, and returns the data rows (as text).
 * Throws ImportInputError for a problem with the whole file; problems in ONE
 * row (a bad date, an unknown product) are left for the consumer to report
 * per row, so the good rows still get imported.
 */
export function parseOrdersCsv(csv: string): CsvRow[] {
  if (csv.length > MAX_CSV_CHARS) throw new ImportInputError(`The CSV is ${csv.length} characters; the limit is ${MAX_CSV_CHARS}. Split it into smaller files and import each one.`);
  const lines = csv.replace(/^﻿/, "").split(/\r?\n/);
  const header = splitCsvLine(lines[0] ?? "", 1).map((h) => h.toLowerCase());
  const unknown = header.filter((h) => !(CSV_COLUMNS as readonly string[]).includes(h));
  const missing = CSV_COLUMNS.filter((c) => !header.includes(c));
  const repeated = header.filter((h, i) => header.indexOf(h) !== i);
  if (unknown.length || missing.length || repeated.length) {
    const parts = [
      missing.length ? `missing: ${missing.join(", ")}` : "",
      unknown.length ? `not allowed: ${unknown.slice(0, 5).map((u) => JSON.stringify(u.slice(0, 30))).join(", ")}` : "",
      repeated.length ? `repeated: ${[...new Set(repeated)].join(", ")}` : "",
    ].filter(Boolean);
    throw new ImportInputError(
      `The first line must be the header order_date,customer_id,product_id,quantity (any order, no other columns; the company is always yours, so there is no company column). Header problem: ${parts.join("; ")}.`,
    );
  }
  const rows: CsvRow[] = [];
  for (let i = 1; i < lines.length; i++) {
    const text = lines[i]!;
    if (text.trim() === "") continue; // blank lines are skipped, but line numbers stay true to the file
    const lineNo = i + 1;
    if (text.length > MAX_LINE_CHARS) throw new ImportInputError(`Line ${lineNo} is longer than ${MAX_LINE_CHARS} characters. Each line is one order: order_date,customer_id,product_id,quantity.`);
    if (rows.length === MAX_ROWS) throw new ImportInputError(`The CSV has more than ${MAX_ROWS} rows. Split it into files of at most ${MAX_ROWS} rows and import each one.`);
    const cells = splitCsvLine(text, lineNo);
    const row = { line: lineNo } as CsvRow;
    header.forEach((h, k) => (row[h as Column] = cells[k] ?? ""));
    // Extra cells beyond the header are kept out; the consumer reports the row.
    if (cells.length !== header.length) row.quantity = `__cells:${cells.length}`;
    rows.push(row);
  }
  if (rows.length === 0) throw new ImportInputError("The CSV has a header but no rows. Add one order per line under the header.");
  return rows;
}

// ---------------------------------------------------------------- queue messages

const csvRowSchema = z.object({
  line: z.number().int().min(2).max(100_000),
  order_date: z.string().max(MAX_LINE_CHARS),
  customer_id: z.string().max(MAX_LINE_CHARS),
  product_id: z.string().max(MAX_LINE_CHARS),
  quantity: z.string().max(MAX_LINE_CHARS),
});

export const IMPORT_ID = /^IMP-[0-9A-F]{12}$/;

/**
 * One queue message = one batch of rows of one import, wrapped in the tenant
 * envelope. The consumer checks every message against this schema before it
 * trusts anything in it.
 */
export const importMessageSchema = z.object({
  kind: z.literal("order-import-batch"),
  v: z.literal(1),
  envelope: tenantEnvelopeSchema,
  import_id: z.string().regex(IMPORT_ID),
  batch: z.number().int().min(1).max(20),
  rows: z.array(csvRowSchema).min(1).max(BATCH_SIZE),
});
export type ImportMessage = z.output<typeof importMessageSchema>;

export function newImportId(): string {
  return `IMP-${crypto.randomUUID().replace(/-/g, "").slice(0, 12).toUpperCase()}`;
}

/** Splits the rows into messages of BATCH_SIZE rows, each carrying the SAME envelope. */
export function buildImportMessages(envelope: TenantEnvelope, importId: string, rows: CsvRow[]): ImportMessage[] {
  const messages: ImportMessage[] = [];
  for (let i = 0; i < rows.length; i += BATCH_SIZE) {
    messages.push(importMessageSchema.parse({ kind: "order-import-batch", v: 1, envelope, import_id: importId, batch: messages.length + 1, rows: rows.slice(i, i + BATCH_SIZE) }));
  }
  return messages;
}

// ---------------------------------------------------------------- starting an import

/** Records a new import for the caller's company. Runs inside forTenant (read-write). */
export async function startImport(db: Queryable, envelope: TenantEnvelope, importId: string, rows: number, batches: number): Promise<void> {
  const company = assertSafeId("orgId", envelope.orgId);
  await db.query(
    "INSERT INTO imports (org_id, import_id, started_by, request_id, status, total_rows, total_batches) VALUES ($1, $2, $3, $4, 'queued', $5, $6)",
    [company, importId, envelope.userId, envelope.requestId, rows, batches],
  );
}

/** The messages could not be put on the queue: nothing will be imported, so say so instead of "queued" forever. */
export async function markImportFailed(db: Queryable, orgId: string, importId: string, reason: string): Promise<void> {
  await db.query("UPDATE imports SET status = 'failed', refused_reason = $3, finished_at = now() WHERE org_id = $1 AND import_id = $2", [
    assertSafeId("orgId", orgId),
    importId,
    reason.slice(0, 300),
  ]);
}

// ---------------------------------------------------------------- authority at run time

/** Who may import orders. Bulk import writes many orders at once, so it is for company admins only. */
export function mayImport(role: string | null): boolean {
  return role !== null && isAdmin(role);
}

/**
 * Re-reads the user's CURRENT membership and role (never the role they had
 * when the import started). Returns null when they may go on, or the reason
 * the import must stop.
 */
export async function recheckImporter(members: MembershipStore, envelope: TenantEnvelope): Promise<string | null> {
  const role = await members.getRole(envelope.orgId, envelope.userId);
  if (role === null) return "The person who started this import is no longer a member of the company, so the remaining rows were not imported.";
  if (!mayImport(role)) return "The person who started this import is no longer a company admin, so the remaining rows were not imported.";
  return null;
}

/** Marks the import refused (once; the first reason wins). Runs inside forTenant. */
export async function refuseImport(db: Queryable, orgId: string, importId: string, reason: string): Promise<void> {
  await db.query(
    "UPDATE imports SET status = 'refused', refused_reason = $3, finished_at = now() WHERE org_id = $1 AND import_id = $2 AND status IN ('queued', 'running')",
    [assertSafeId("orgId", orgId), importId, reason.slice(0, 300)],
  );
}

// ---------------------------------------------------------------- the consumer's work

/** The order made from row `line` of import `importId`: the SAME id on every retry, so a retry hits the primary key instead of making a second order. */
export async function orderIdFor(importId: string, line: number): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${importId}:${line}`)));
  const hex = [...digest].map((b) => b.toString(16).padStart(2, "0")).join("").toUpperCase();
  return `SO-I${hex.slice(0, 9)}`;
}

export type RowFailure = { code: string; reason: string };

const positiveInt = (max: number) => (text: string) => (/^\d{1,9}$/.test(text) && Number(text) >= 1 && Number(text) <= max ? Number(text) : null);
const customerId = positiveInt(2_147_483_647);
const productId = positiveInt(2_147_483_647);
const quantity = positiveInt(MAX_QUANTITY);

/**
 * Checks one row's cells. Returns the order input, or why the row fails.
 * Reasons never repeat the cell's text: a CSV cell is untrusted data, and the
 * model reads these reasons.
 */
export function validateRow(row: z.output<typeof csvRowSchema>, now: Date): { ok: true; order: { order_date: string; customer_id: number; product_id: number; quantity: number } } | ({ ok: false } & RowFailure) {
  if (row.quantity.startsWith("__cells:")) return { ok: false, code: "wrong_columns", reason: `This line has ${row.quantity.slice(8)} cells; it needs exactly 4, matching the header.` };
  for (const c of CSV_COLUMNS) if (row[c] === "") return { ok: false, code: "missing_value", reason: `${c} is empty.` };
  if (!z.iso.date().safeParse(row.order_date).success) return { ok: false, code: "bad_date", reason: "order_date is not a real date in the form YYYY-MM-DD." };
  if (row.order_date > todayUtc(now)) return { ok: false, code: "future_date", reason: `order_date is in the future (today is ${todayUtc(now)} UTC).` };
  const c = customerId(row.customer_id);
  if (c === null) return { ok: false, code: "bad_number", reason: "customer_id must be a whole number greater than 0." };
  const p = productId(row.product_id);
  if (p === null) return { ok: false, code: "bad_number", reason: "product_id must be a whole number greater than 0." };
  const q = quantity(row.quantity);
  if (q === null) return { ok: false, code: "bad_quantity", reason: `quantity must be a whole number from 1 to ${MAX_QUANTITY}.` };
  return { ok: true, order: { order_date: row.order_date, customer_id: c, product_id: p, quantity: q } };
}

export type BatchOutcome =
  /** The batch was handled (some rows may have failed; that is recorded). */
  | { kind: "done"; imported: number; failed: number; skipped: number; finished: boolean }
  /** No such import for this company and user: nothing was written. */
  | { kind: "unknown_import" }
  /** The import was already refused or failed: nothing was written. */
  | { kind: "stopped"; status: string };

type ImportHead = { status: string; total_rows: number; started_by: string };

/** Locks the import's row for this transaction, so two batches of ONE import are written one after the other. */
async function lockImport(db: Queryable, orgId: string, importId: string, userId: string): Promise<ImportHead | null> {
  const head = (await db.query("SELECT status, total_rows, started_by FROM imports WHERE org_id = $1 AND import_id = $2 FOR UPDATE", [orgId, importId])).rows[0] as
    | ImportHead
    | undefined;
  // An import of another company is invisible (RLS + org_id = $1); one started by someone else is treated the same.
  if (!head || head.started_by !== userId) return null;
  return head;
}

/** Sets running/finished from the rows recorded so far. */
async function updateProgress(db: Queryable, orgId: string, importId: string, total: number): Promise<boolean> {
  const recorded = Number((await db.query("SELECT count(*) AS n FROM import_rows WHERE org_id = $1 AND import_id = $2", [orgId, importId])).rows[0].n);
  const finished = recorded >= total;
  await db.query(
    `UPDATE imports SET status = CASE WHEN $3 THEN 'finished' ELSE 'running' END, finished_at = CASE WHEN $3 THEN now() ELSE NULL END
     WHERE org_id = $1 AND import_id = $2 AND status IN ('queued', 'running')`,
    [orgId, importId, finished],
  );
  return finished;
}

async function recordFailure(db: Queryable, orgId: string, importId: string, line: number, failure: RowFailure): Promise<void> {
  await db.query(
    "INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason_code, reason) VALUES ($1, $2, $3, 'failed', $4, $5) ON CONFLICT DO NOTHING",
    [orgId, importId, line, failure.code, failure.reason.slice(0, 300)],
  );
}

/**
 * Writes ONE batch. MUST run inside forTenant's read-write transaction for the
 * envelope's company, AFTER recheckImporter() said the user may still import.
 *
 * Idempotent: a row already in import_rows is skipped, and an order and its
 * import_rows row are written in the same transaction, so a batch delivered
 * twice never makes a second order. Each row runs in its own SAVEPOINT, so a
 * row the database refuses fails alone and the rest of the batch still commits.
 */
export async function processImportBatch(db: Queryable, message: ImportMessage, now = new Date()): Promise<BatchOutcome> {
  const orgId = assertSafeId("orgId", message.envelope.orgId);
  const importId = message.import_id;
  const head = await lockImport(db, orgId, importId, message.envelope.userId);
  if (!head) return { kind: "unknown_import" };
  if (head.status !== "queued" && head.status !== "running") return { kind: "stopped", status: head.status };

  const lines = message.rows.map((r) => r.line);
  const done = new Set(
    ((await db.query("SELECT row_number FROM import_rows WHERE org_id = $1 AND import_id = $2 AND row_number = ANY($3::int[])", [orgId, importId, lines])).rows as {
      row_number: number;
    }[]).map((r) => r.row_number),
  );

  // Which ids exist IN THIS COMPANY (RLS + org_id = $1). Another company's id
  // fails exactly like an id that does not exist, so nothing leaks.
  const checked = message.rows.map((row) => ({ row, result: validateRow(row, now) }));
  const valid = checked.flatMap((c) => (c.result.ok ? [c.result.order] : []));
  const customers = new Set(
    ((await db.query("SELECT customer_id FROM customers WHERE org_id = $1 AND customer_id = ANY($2::int[])", [orgId, valid.map((o) => o.customer_id)])).rows as { customer_id: number }[]).map(
      (r) => r.customer_id,
    ),
  );
  const products = new Set(
    ((await db.query("SELECT product_id FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])", [orgId, valid.map((o) => o.product_id)])).rows as { product_id: number }[]).map(
      (r) => r.product_id,
    ),
  );

  let imported = 0;
  let failed = 0;
  let skipped = 0;
  for (const { row, result } of checked) {
    if (done.has(row.line)) {
      skipped++; // already handled by an earlier delivery of this message
      continue;
    }
    let failure: RowFailure | null = result.ok ? null : { code: result.code, reason: result.reason };
    if (result.ok && !customers.has(result.order.customer_id)) failure = { code: "unknown_customer", reason: `customer_id ${result.order.customer_id} is not one of your company's customers.` };
    else if (result.ok && !products.has(result.order.product_id)) failure = { code: "unknown_product", reason: `product_id ${result.order.product_id} is not one of your company's products.` };
    if (failure || !result.ok) {
      await recordFailure(db, orgId, importId, row.line, failure!);
      failed++;
      continue;
    }
    const orderId = await orderIdFor(importId, row.line);
    await db.query("SAVEPOINT import_row");
    try {
      await createOrder(db, orgId, { customer_id: result.order.customer_id, items: [{ product_id: result.order.product_id, quantity: result.order.quantity }], order_date: result.order.order_date }, now, orderId, {
        userId: message.envelope.userId,
        requestId: message.envelope.requestId,
      });
      await db.query("INSERT INTO import_rows (org_id, import_id, row_number, outcome, order_id) VALUES ($1, $2, $3, 'imported', $4)", [orgId, importId, row.line, orderId]);
      await db.query("RELEASE SAVEPOINT import_row");
      imported++;
    } catch (error) {
      await db.query("ROLLBACK TO SAVEPOINT import_row");
      // A problem with THIS row (our own validation, or a constraint the
      // database enforces) fails only this row. Anything else (connection,
      // timeout) is thrown, so the whole message is retried later.
      const code = (error as { code?: unknown }).code;
      if (error instanceof OrderInputError) await recordFailure(db, orgId, importId, row.line, { code: "rejected", reason: error.message.slice(0, 300) });
      else if (code === "23505") await recordFailure(db, orgId, importId, row.line, { code: "duplicate_order", reason: "An order with this row's id already exists, so the row was not imported again." });
      else if (typeof code === "string" && /^(22|23)/.test(code)) await recordFailure(db, orgId, importId, row.line, { code: "rejected", reason: "The database refused this row's values." });
      else throw error;
      failed++;
    }
  }
  const finished = await updateProgress(db, orgId, importId, head.total_rows);
  return { kind: "done", imported, failed, skipped, finished };
}

/**
 * The dead-letter queue's work: this message failed every retry, so mark each
 * of its rows that is not recorded yet as failed. The import then still
 * FINISHES, with a clear reason, instead of waiting forever. Runs inside
 * forTenant for the envelope's company. It writes no orders.
 */
export async function giveUpOnBatch(db: Queryable, message: ImportMessage, attempts: number): Promise<BatchOutcome> {
  const orgId = assertSafeId("orgId", message.envelope.orgId);
  const head = await lockImport(db, orgId, message.import_id, message.envelope.userId);
  if (!head) return { kind: "unknown_import" };
  if (head.status !== "queued" && head.status !== "running") return { kind: "stopped", status: head.status };
  let failed = 0;
  for (const row of message.rows) {
    const r = await db.query(
      `INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason_code, reason) VALUES ($1, $2, $3, 'failed', 'gave_up', $4) ON CONFLICT DO NOTHING`,
      [orgId, message.import_id, row.line, `This row's batch failed ${attempts} time(s) for a temporary reason (for example the database was unreachable), so it was set aside. Import this row again.`],
    );
    failed += r.rowCount ?? 0;
  }
  const finished = await updateProgress(db, orgId, message.import_id, head.total_rows);
  return { kind: "done", imported: 0, failed, skipped: message.rows.length - failed, finished };
}

// ---------------------------------------------------------------- status

export const importStatusInput = z.object({
  import_id: z
    .string()
    .trim()
    .regex(IMPORT_ID, "import_id looks like IMP-1A2B3C4D5E6F (from bulk_import_orders)")
    .optional()
    .describe("The import_id that bulk_import_orders returned. Leave out to see your most recent import."),
});

const MAX_FAILURES_SHOWN = 10;

export const importStatusOutput = z.object({
  import_id: z.string(),
  status: z.enum(["queued", "running", "finished", "refused", "failed"]),
  finished: z.boolean().describe("true when nothing more will happen: every row is done or failed, or the import was refused or could not be queued."),
  total_rows: z.number(),
  rows_imported: z.number(),
  rows_failed: z.number(),
  rows_waiting: z.number().describe("Rows not handled yet. After a refusal these will never be imported."),
  stopped_reason: z.string().nullable().describe("Why the import stopped early (refused or failed), else null."),
  failures_by_reason: z.array(z.object({ code: z.string(), rows: z.number() })).describe("How many rows failed for each kind of reason."),
  failures: z
    .array(z.object({ line: z.number().describe("Line number in the CSV file; the header is line 1."), code: z.string(), reason: z.string() }))
    .describe(`The first ${MAX_FAILURES_SHOWN} failed rows, by line number.`),
  more_failures: z.number().describe("Failed rows not listed above."),
  started_at: z.string(),
});
export type ImportStatus = z.output<typeof importStatusOutput>;

/**
 * The caller's OWN import (company AND user), or their latest one. Another
 * user's or another company's import gives the same "not found" as an id that
 * does not exist. Runs inside forTenant (read-only).
 */
export async function getImportStatus(db: Queryable, orgId: string, userId: string, importId?: string): Promise<ImportStatus> {
  const company = assertSafeId("orgId", orgId);
  const head = (
    await db.query(
      `SELECT import_id, status, total_rows, refused_reason, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS started_at
       FROM imports WHERE org_id = $1 AND started_by = $2 AND ($3::text IS NULL OR import_id = $3)
       ORDER BY created_at DESC LIMIT 1`,
      [company, userId, importId ?? null],
    )
  ).rows[0] as { import_id: string; status: ImportStatus["status"]; total_rows: number; refused_reason: string | null; started_at: string } | undefined;
  if (!head) {
    throw new OrderInputError(
      importId ? `Import ${importId} was not found among your imports. Check the id that bulk_import_orders returned.` : "You have not started any import yet. Use bulk_import_orders first.",
    );
  }
  const counts = (
    await db.query("SELECT outcome, reason_code, count(*)::int AS n FROM import_rows WHERE org_id = $1 AND import_id = $2 GROUP BY outcome, reason_code ORDER BY n DESC", [company, head.import_id])
  ).rows as { outcome: string; reason_code: string | null; n: number }[];
  const failures = (
    await db.query(
      "SELECT row_number AS line, reason_code AS code, reason FROM import_rows WHERE org_id = $1 AND import_id = $2 AND outcome = 'failed' ORDER BY row_number LIMIT $3",
      [company, head.import_id, MAX_FAILURES_SHOWN],
    )
  ).rows as { line: number; code: string; reason: string }[];
  const rowsImported = counts.filter((c) => c.outcome === "imported").reduce((a, c) => a + c.n, 0);
  const rowsFailed = counts.filter((c) => c.outcome === "failed").reduce((a, c) => a + c.n, 0);
  return {
    import_id: head.import_id,
    status: head.status,
    finished: head.status === "finished" || head.status === "refused" || head.status === "failed",
    total_rows: head.total_rows,
    rows_imported: rowsImported,
    rows_failed: rowsFailed,
    rows_waiting: Math.max(0, head.total_rows - rowsImported - rowsFailed),
    stopped_reason: head.refused_reason,
    failures_by_reason: counts.filter((c) => c.outcome === "failed").map((c) => ({ code: c.reason_code ?? "unknown", rows: c.n })),
    failures,
    more_failures: Math.max(0, rowsFailed - failures.length),
    started_at: head.started_at,
  };
}

export function importStatusAsText(s: ImportStatus): string {
  const head =
    s.status === "finished"
      ? `Import ${s.import_id} is finished: ${s.rows_imported} of ${s.total_rows} row(s) imported, ${s.rows_failed} failed.`
      : s.status === "refused" || s.status === "failed"
        ? `Import ${s.import_id} stopped (${s.status}): ${s.rows_imported} imported, ${s.rows_failed} failed, ${s.rows_waiting} not imported. Reason: ${s.stopped_reason}`
        : `Import ${s.import_id} is ${s.status}: ${s.rows_imported} imported, ${s.rows_failed} failed, ${s.rows_waiting} still waiting of ${s.total_rows}. Check again in a few seconds.`;
  if (s.rows_failed === 0) return head;
  const lines = s.failures.map((f) => `- line ${f.line}: ${f.reason}`);
  const more = s.more_failures > 0 ? `\n…and ${s.more_failures} more failed row(s): ${s.failures_by_reason.map((r) => `${r.code} ${r.rows}`).join(", ")}.` : "";
  return `${head}\nFailed rows (fix them and import just those lines again):\n${lines.join("\n")}${more}`;
}

export function queuedAsText(r: BulkImportResult): string {
  return `Import ${r.import_id} started: ${r.rows_queued} row(s) in ${r.batches} batch(es) are being imported in the background. Call get_import_status with import_id ${r.import_id} to see progress and any failed rows.`;
}

// ---------------------------------------------------------------- the consumer, as plain code

/** What the consumer needs from the outside world. The Cloudflare edge (import-queue.ts) passes real ones; tests may pass fakes. */
export type ImportDeps = {
  members: MembershipStore;
  /** Runs fn inside forTenant for this company (read-write), via the tenant router. */
  withCompany: <T>(envelope: TenantEnvelope, fn: (db: Queryable) => Promise<T>) => Promise<T>;
  log: (line: string) => void;
  /**
   * Step 20: did the company's plan go DOWN (a cancellation or downgrade)
   * after this import started? Returns the reason to record, or null.
   * Optional so older tests and fakes keep working; production always sets it.
   */
  planStopped?: (envelope: TenantEnvelope, importId: string) => Promise<string | null>;
};

export type MessageVerdict = "ack" | "retry";

/**
 * Handles ONE message from the order-imports queue and says whether to ack it
 * or retry it. Rules:
 *   - a body that is not a valid import message: ack (retrying cannot fix it);
 *   - the user lost the right to import: mark the import refused, ack;
 *   - an import that is not this company's and this user's: ack, write nothing;
 *   - bad rows: recorded as failed rows, ack;
 *   - anything else (Neon or D1 unreachable, a timeout): retry. After
 *     max_retries the message goes to the dead-letter queue.
 */
export async function handleImportMessage(body: unknown, deps: ImportDeps): Promise<MessageVerdict> {
  const parsed = importMessageSchema.safeParse(body);
  if (!parsed.success) {
    deps.log("[imports] dropped a message that is not a valid import batch");
    return "ack";
  }
  const message = parsed.data;
  const prefix = `[${logPrefix(message.envelope)}import:${message.import_id}:batch:${message.batch}]`;
  // AUTHORITY AT RUN TIME: re-read the user's membership and role NOW, before
  // this batch writes anything. Never trust the role they had at the start.
  const refusal = await recheckImporter(deps.members, message.envelope);
  if (refusal) {
    await deps.withCompany(message.envelope, (db) => refuseImport(db, message.envelope.orgId, message.import_id, refusal));
    deps.log(`${prefix} refused: the starter may no longer import`);
    return "ack";
  }
  // Step 20: the same run-time rule for the PLAN: a cancellation since the
  // import started stops it here, before this batch writes anything.
  const stopped = deps.planStopped ? await deps.planStopped(message.envelope, message.import_id) : null;
  if (stopped) {
    await deps.withCompany(message.envelope, (db) => refuseImport(db, message.envelope.orgId, message.import_id, stopped));
    deps.log(`${prefix} refused: the company's plan went down after the import started`);
    return "ack";
  }
  const outcome = await deps.withCompany(message.envelope, (db) => processImportBatch(db, message));
  if (outcome.kind === "done") deps.log(`${prefix} imported=${outcome.imported} failed=${outcome.failed} skipped=${outcome.skipped} finished=${outcome.finished}`);
  else deps.log(`${prefix} nothing written (${outcome.kind === "stopped" ? `import ${outcome.status}` : "no such import for this company and user"})`);
  return "ack";
}

/** Handles ONE message from the dead-letter queue: its rows are marked failed (gave_up). */
export async function handleDeadLetter(body: unknown, attempts: number, deps: ImportDeps): Promise<MessageVerdict> {
  const parsed = importMessageSchema.safeParse(body);
  if (!parsed.success) {
    deps.log("[imports-dlq] dropped a message that is not a valid import batch");
    return "ack";
  }
  const message = parsed.data;
  const prefix = `[${logPrefix(message.envelope)}import:${message.import_id}:batch:${message.batch}]`;
  // Same rule as the main consumer: a removed or demoted starter stops the import.
  const refusal = await recheckImporter(deps.members, message.envelope);
  if (refusal) {
    await deps.withCompany(message.envelope, (db) => refuseImport(db, message.envelope.orgId, message.import_id, refusal));
    deps.log(`${prefix} dead letter: import refused`);
    return "ack";
  }
  const outcome = await deps.withCompany(message.envelope, (db) => giveUpOnBatch(db, message, attempts));
  deps.log(`${prefix} dead letter: ${outcome.kind === "done" ? `${outcome.failed} row(s) marked failed, finished=${outcome.finished}` : "nothing written"}`);
  return "ack";
}
