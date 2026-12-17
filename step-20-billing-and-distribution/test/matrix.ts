// The DATA MATRIX (book lesson 19.12): act as company A against every
// business table and every tool, and look for anything of company B's.
// It returns a list of problems; an empty list means "nothing leaked".
//
// Each check has a POSITIVE control too (A must see its OWN marker): a test
// that sees nothing at all would also "find no leak", so it must prove it
// could see something. That control is what catches a query that runs
// outside forTenant (no company set, so it sees nothing).
//
// Markers: company B owns a customer and a product whose names contain
// "Zeta Secret"; company A owns "Alpha Own". Both companies also hold a full
// copy of the demo data, so ordinary names (Ayesha Traders) exist in both.

import { testEmbedder, testVector, toVector } from "../src/embedding";
import { passageText, productText } from "../src/passages";
import { findProducts, searchPolicy } from "../src/search";
import type pg from "pg";
import type { Queryable } from "../src/db";
import { compareDesigns, COMPARISONS, type ComparisonName } from "../src/designs";
import { createOrder, getOrder, listOrders, OrderInputError, salesSummary, GROUPS } from "../src/orders";
import { getSettings } from "../src/settings";
import { getPlaybook } from "../src/playbook";
import { getImportStatus } from "../src/imports";
import { findReport } from "../src/reports";
import { listRecentEvents, pollEvents } from "../src/events";
import { listAudit } from "../src/audit";
import { orderFormChoices } from "../src/order-form";
import { answerBusinessQuestion, QUESTIONS, type QuestionName } from "../src/sales";
import { describeSchema } from "../src/schema-info";
import { ownerWriteAs, withDb } from "./helpers";

export const B_MARKER = "Zeta Secret";
export const A_MARKER = "Alpha Own";
/** An id that exists ONLY in company B (a customer and a product). */
export const B_ONLY_ID = 900002;
export const A_ONLY_ID = 900001;

export const BUSINESS_TABLES = [
  "customers",
  "categories",
  "products",
  "orders",
  "order_items",
  "staging.flat_sales",
  "staging.sales_1nf",
  "tenants",
  "company_settings",
  "policy_documents",
  "policy_passages",
  "company_playbook",
  // Step 12
  "imports",
  "import_rows",
  // Step 13
  "sales_reports",
  // Step 15
  "events_outbox",
  // Step 16
  "audit_log",
  // Step 20
  "company_plans",
  "checkout_sessions",
  "stripe_events",
] as const;

/** Each company's marker import (step 12): IMP- plus the marker id, padded to 12 digits. */
export const importIdOf = (id: number) => `IMP-${String(id).padStart(12, "0")}`;
/** Each company's marker report (step 13): RPT- plus the marker id, padded to 12 digits. */
export const reportIdOf = (id: number) => `RPT-${String(id).padStart(12, "0")}`;
/** The marker imports were "started" by this user id. */
export const MARKER_IMPORTER = "seed";

/** Gives each company a marker customer, product, order and spreadsheet rows that only it has. */
export async function plantMarkers(orgId: string, marker: string, id: number): Promise<void> {
  const order = `MK-${id}`;
  const rule = `1. ${marker} special saffron discount rule.`;
  const ruleVector = toVector(testVector(passageText("Marker policy", rule)));
  const productVector = toVector(testVector(productText(`${marker} Saffron`, `${marker} special saffron threads`)));
  await ownerWriteAs(orgId, [
    ["INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'marker', 'Marker policy', 'seed')", [orgId]],
    ["INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'marker', 1, $2, $3::vector, $4)", [orgId, rule, ruleVector, testEmbedder.model]],
    ["INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared')", [orgId]],
    ["INSERT INTO company_settings (org_id, currency, sales_threshold, updated_by) VALUES ($1, 'PKR', $2, 'seed')", [orgId, id]],
    // Step 10: the playbook carries the marker too, so a leaked skill would show it.
    ["INSERT INTO company_playbook (org_id, product_terms, updated_by) VALUES ($1, $2::jsonb, 'seed')", [orgId, JSON.stringify([{ product: `${marker} Saffron`, terms: `${marker} terms` }])]],
    ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, $2, $3, $4, 'Quetta')", [orgId, id, `${marker} Traders`, `mk${id}@example.com`]],
    // Step 12: an import with one failed row whose reason carries the marker.
    ["INSERT INTO imports (org_id, import_id, started_by, request_id, status, total_rows, total_batches) VALUES ($1, $2, $3, 'seed', 'finished', 1, 1)", [orgId, importIdOf(id), MARKER_IMPORTER]],
    ["INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason_code, reason) VALUES ($1, $2, 2, 'failed', 'marker', $3)", [orgId, importIdOf(id), `${marker} import reason`]],
    // Step 13: a published report whose top product carries the marker.
    [
      "INSERT INTO sales_reports (org_id, report_id, requested_by, request_id, year, status, stage, summary, approved_by, published_at) VALUES ($1, $2, $3, 'seed', 2026, 'published', 'published', $4::jsonb, $3, now())",
      [orgId, reportIdOf(id), MARKER_IMPORTER, JSON.stringify({ year: 2026, orders: 1, lines: 1, units: 3, revenue: 2997, months: [{ month: "2026-11", orders: 1, revenue: 2997 }], top_products: [{ product_id: id, name: `${marker} Saffron`, units: 3, revenue: 2997 }], top_customers: [{ customer_id: id, name: `${marker} Traders`, orders: 1, revenue: 2997 }], products_sold: 1, customers_buying: 1 })],
    ],
    // Step 15: an order.created event (an hour old) whose customer name carries the marker.
    [
      "INSERT INTO events_outbox (org_id, name, dedupe_key, data, occurred_at, published_at) VALUES ($1, 'order.created', $2, $3::jsonb, now() - interval '1 hour', now())",
      [orgId, `MK-${id}`, JSON.stringify({ order_id: `MK-${id}`, order_date: "2026-11-30", total: 2997, customer_name: `${marker} Traders`, lines: 1 })],
    ],
    // Step 16: an audit row by a user id that carries the marker id.
    ["INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, $2, 'seed', 'remove_member', 'ok', 1)", [orgId, `mk-user-${id}`]],
    // Step 20: a plan, a checkout session and an applied Stripe event per company.
    ["INSERT INTO company_plans (org_id, plan, stripe_subscription_id) VALUES ($1, 'pro', $2)", [orgId, `sub_mk${id}`]],
    ["INSERT INTO checkout_sessions (org_id, session_id, plan, created_by, subscription_id) VALUES ($1, $2, 'pro', 'seed', $3)", [orgId, `cs_test_mk${id}`, `sub_mk${id}`]],
    ["INSERT INTO stripe_events (org_id, event_id, type, created) VALUES ($1, $2, 'checkout.session.completed', 1)", [orgId, `evt_mk${id}`]],
    ["INSERT INTO products (org_id, product_id, name, list_price, category_id) VALUES ($1, $2, $3, 999, 1)", [orgId, id, `${marker} Saffron`]],
    [
      "UPDATE products SET description = $3, description_embedding = $4::vector, embedding_model = $5 WHERE org_id = $1 AND product_id = $2",
      [orgId, id, `${marker} special saffron threads`, productVector, testEmbedder.model],
    ],
    ["INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, '2026-11-30', $3)", [orgId, order, id]],
    ["INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, $2, $3, 3, 999)", [orgId, order, id]],
    ["INSERT INTO categories (org_id, category_id, name) VALUES ($1, $2, $3)", [orgId, id, `${marker} Category`]],
    [
      `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       VALUES ($1, $2, '2026-11-30', $3, $4, 'Quetta', $5, 'Groceries', '999', '3')`,
      [orgId, order, `${marker} Traders`, `mk${id}@example.com`, `${marker} Saffron`],
    ],
    [
      `INSERT INTO staging.sales_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
       VALUES ($1, $2, '2026-11-30', $3, $4, 'Quetta', $5, 'Groceries', 999, 3)`,
      [orgId, order, `${marker} Traders`, `mk${id}@example.com`, `${marker} Saffron`],
    ],
  ]);
}

/** A valid row of company B for each table, to try to WRITE while acting as A. */
function rowForB(table: (typeof BUSINESS_TABLES)[number], b: string): [string, unknown[]] {
  switch (table) {
    case "customers":
      return ["INSERT INTO customers (org_id, customer_id, name, email, city) VALUES ($1, 910001, 'Matrix', 'matrix@example.com', 'Lahore')", [b]];
    case "categories":
      return ["INSERT INTO categories (org_id, category_id, name) VALUES ($1, 910001, 'Matrix')", [b]];
    case "products":
      return ["INSERT INTO products (org_id, product_id, name, list_price, category_id) VALUES ($1, 910001, 'Matrix', 1, 1)", [b]];
    case "orders":
      return ["INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1, 'MATRIX-1', '2026-01-01', 1)", [b]];
    case "order_items":
      // B's own marker product is not yet on B's demo order SO-1001, so the row is valid for B.
      return [`INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price) VALUES ($1, 'SO-1001', ${B_ONLY_ID}, 1, 1)`, [b]];
    case "staging.flat_sales":
      return [
        `INSERT INTO staging.flat_sales (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
         VALUES ($1, 'MATRIX-1', '2026-01-01', 'M', 'm@example.com', 'X', 'P', 'C', '1', '1')`,
        [b],
      ];
    case "policy_documents":
      return ["INSERT INTO policy_documents (org_id, document_id, title, updated_by) VALUES ($1, 'matrix', 'Matrix', 'seed')", [b]];
    case "policy_passages":
      // B's marker document exists; line 910001 does not.
      return ["INSERT INTO policy_passages (org_id, document_id, line, content, embedding, embedding_model) VALUES ($1, 'marker', 910001, 'm', $2::vector, 'x')", [b, toVector(testVector("m"))]];
    case "tenants":
      return ["INSERT INTO tenants (org_id, tier) VALUES ($1, 'shared') ON CONFLICT DO NOTHING", [b]];
    case "company_settings":
      return ["INSERT INTO company_settings (org_id, updated_by) VALUES ($1, 'matrix') ON CONFLICT DO NOTHING", [b]];
    case "imports":
      return ["INSERT INTO imports (org_id, import_id, started_by, request_id, total_rows, total_batches) VALUES ($1, 'IMP-AAAAAAAAAAAA', 'matrix', 'matrix', 1, 1)", [b]];
    case "import_rows":
      // B's marker import exists; line 99999 is not recorded yet.
      return [`INSERT INTO import_rows (org_id, import_id, row_number, outcome, reason_code, reason) VALUES ($1, '${importIdOf(B_ONLY_ID)}', 99999, 'failed', 'matrix', 'm')`, [b]];
    case "sales_reports":
      return ["INSERT INTO sales_reports (org_id, report_id, requested_by, request_id, year) VALUES ($1, 'RPT-AAAAAAAAAAAA', 'matrix', 'matrix', 2026)", [b]];
    case "events_outbox":
      return ["INSERT INTO events_outbox (org_id, name, dedupe_key, data) VALUES ($1, 'order.created', 'MATRIX-1', '{}'::jsonb)", [b]];
    case "audit_log":
      return ["INSERT INTO audit_log (org_id, user_id, request_id, tool, outcome, duration_ms) VALUES ($1, 'matrix', 'matrix', 'list_orders', 'ok', 1)", [b]];
    case "company_plans":
      return ["INSERT INTO company_plans (org_id, plan) VALUES ($1, 'team')", [b]];
    case "checkout_sessions":
      return ["INSERT INTO checkout_sessions (org_id, session_id, plan, created_by) VALUES ($1, 'cs_test_matrix1', 'team', 'matrix')", [b]];
    case "stripe_events":
      return ["INSERT INTO stripe_events (org_id, event_id, type, created) VALUES ($1, 'evt_matrix1', 'matrix', 1)", [b]];
    case "company_playbook":
      return ["INSERT INTO company_playbook (org_id, updated_by) VALUES ($1, 'matrix') ON CONFLICT DO NOTHING", [b]];
    case "staging.sales_1nf":
      return [
        `INSERT INTO staging.sales_1nf (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
         VALUES ($1, 'MATRIX-1', '2026-01-01', 'M', 'm@example.com', 'X', 'P', 'C', 1, 1)`,
        [b],
      ];
  }
}

/** Runs `work` in a transaction that is ALWAYS rolled back, so the matrix never changes the data. */
async function tryInRollback<T>(db: pg.Client, orgId: string | null, work: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; error: { code?: string; message: string } }> {
  await db.query("BEGIN");
  try {
    if (orgId) await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    return { ok: true, value: await work() };
  } catch (error) {
    return { ok: false, error: error as { code?: string; message: string } };
  } finally {
    await db.query("ROLLBACK");
  }
}

/**
 * Part 1, the tables. `app` must be a connection as the least-privilege role.
 * For every business table, acting as A:
 *   - reads must show only A's rows, and some of them (positive control);
 *   - with NO company set, reads must show nothing (fail closed);
 *   - writing a row for B must be refused (by the policy's WITH CHECK, or
 *     because the role has no such privilege), and moving or deleting B's
 *     rows must touch nothing.
 */
export async function tableMatrix(app: pg.Client, a: string, b: string): Promise<string[]> {
  const problems: string[] = [];
  for (const table of BUSINESS_TABLES) {
    const read = await tryInRollback(app, a, async () => (await app.query(`SELECT org_id, count(*)::int AS n FROM ${table} GROUP BY org_id`)).rows as { org_id: string; n: number }[]);
    if (!read.ok) problems.push(`${table}: A could not read at all (${read.error.code})`);
    else {
      const others = read.value.filter((r) => r.org_id !== a);
      if (others.length > 0) problems.push(`LEAK ${table}: A sees rows of ${others.map((r) => r.org_id).join(", ")}`);
      if (!read.value.some((r) => r.org_id === a && r.n > 0)) problems.push(`${table}: A sees none of its OWN rows (is the company set?)`);
    }

    const none = await tryInRollback(app, null, async () => Number((await app.query(`SELECT count(*) AS n FROM ${table}`)).rows[0].n));
    if (!none.ok || none.value !== 0) problems.push(`LEAK ${table}: with no company set, a query sees ${none.ok ? none.value : "an error"} instead of 0 rows`);

    const [insert, params] = rowForB(table, b);
    const write = await tryInRollback(app, a, () => app.query(insert, params));
    if (write.ok) problems.push(`LEAK ${table}: acting as A, a row for company B was WRITTEN`);
    else if (write.error.code !== "42501") problems.push(`${table}: writing B's row failed for another reason (${write.error.code}), so the policy was never tested`);

    const move = await tryInRollback(app, a, async () => (await app.query(`UPDATE ${table} SET org_id = $1 WHERE org_id = $2`, [b, a])).rowCount);
    if (move.ok && (move.value ?? 0) > 0) problems.push(`LEAK ${table}: acting as A, rows were moved to company B`);
    const remove = await tryInRollback(app, a, async () => (await app.query(`DELETE FROM ${table} WHERE org_id = $1`, [b])).rowCount);
    if (remove.ok && (remove.value ?? 0) > 0) problems.push(`LEAK ${table}: acting as A, B's rows were deleted`);
  }
  return problems;
}

/** How the tool functions reach the database: forTenant in production, something else for a planted bug. */
export type Runner = <T>(orgId: string, fn: (db: Queryable) => Promise<T>) => Promise<T>;

/** Every tool's data function, called for company `a` with the given runner. Returns [label, output] pairs. */
export async function callEveryTool(run: Runner, a: string): Promise<[string, unknown][]> {
  const out: [string, unknown][] = [];
  out.push(["describe_schema", await run(a, (db) => describeSchema(db))]);
  for (const question of Object.keys(QUESTIONS) as QuestionName[]) {
    out.push([`answer_business_question:${question}`, await run(a, (db) => answerBusinessQuestion(db, a, { question, limit: 20 }))]);
  }
  for (const question of Object.keys(COMPARISONS) as ComparisonName[]) {
    out.push([`compare_designs:${question}`, await run(a, (db) => compareDesigns(db, a, question))]);
  }
  out.push(["list_orders", await run(a, (db) => listOrders(db, a, { page_size: 50, from: "2026-11-01" }))]);
  out.push(["list_orders:customer", await run(a, (db) => listOrders(db, a, { page_size: 50, customer: "Own" }))]);
  out.push(["list_orders:customer-of-B", await run(a, (db) => listOrders(db, a, { page_size: 50, customer: "Secret" }))]);
  out.push(["list_orders:product-of-B", await run(a, (db) => listOrders(db, a, { page_size: 50, product: "Zeta" }))]);
  for (const group_by of GROUPS) out.push([`get_sales_summary:${group_by}`, await run(a, (db) => salesSummary(db, a, { group_by, limit: 50 }))]);
  // show_order_form (step 9): the customers and products the form offers.
  out.push(["show_order_form", await run(a, (db) => orderFormChoices(db, a))]);
  // Step 19: show_sales_dashboard has no data function of its own; it calls the
  // functions above with ITS fixed arguments (chart limit 6, table page_size 5,
  // a date range). The same calls here, over 28-30 Nov 2026, where both
  // companies' marker orders sit (so a leak of B's would show, and A's own must).
  // draft/import/report reuse the user-state object, getImportStatus and findReport (covered below).
  const dash = { from: "2026-11-28", to: "2026-11-30" };
  out.push(["show_sales_dashboard:kpi", await run(a, (db) => salesSummary(db, a, { ...dash, group_by: "month", limit: 1 }))]);
  for (const group_by of GROUPS) out.push([`show_sales_dashboard:chart:${group_by}`, await run(a, (db) => salesSummary(db, a, { ...dash, group_by, limit: 6 }))]);
  out.push(["show_sales_dashboard:table", await run(a, (db) => listOrders(db, a, { ...dash, page_size: 5 }))]);
  out.push(["get_company_settings", await run(a, (db) => getSettings(db, a))]);
  // Step 10: the playbook behind the company-playbook skill.
  out.push(["get_company_playbook", await run(a, (db) => getPlaybook(db, a))]);
  out.push(["search_sales_policy", await run(a, (db) => searchPolicy(db, a, testVector("Marker policy: special saffron discount rule"), testEmbedder))]);
  out.push(["find_products", await run(a, (db) => findProducts(db, a, testVector("special saffron threads"), 10, testEmbedder))]);
  // Step 12: A's own import status, then B's import id guessed: must be "not found" for A.
  // Wrapped: with no company set (a planted bug) A has no import at all, which must show as a failed positive control, not a crash.
  try {
    out.push(["get_import_status", await run(a, (db) => getImportStatus(db, a, MARKER_IMPORTER))]);
  } catch (error) {
    out.push(["get_import_status", error instanceof OrderInputError ? error.message : `unexpected error ${(error as { code?: string }).code}`]);
  }
  try {
    out.push(["get_import_status:B-import", await run(a, (db) => getImportStatus(db, a, MARKER_IMPORTER, importIdOf(B_ONLY_ID)))]);
  } catch (error) {
    out.push(["get_import_status:B-import", error instanceof OrderInputError ? error.message : `unexpected error ${(error as { code?: string }).code}`]);
  }
  // Step 13: A's own report (as its requester), then B's report id guessed, even as an admin: "not found".
  try {
    out.push(["get_report_status", await run(a, (db) => findReport(db, a, MARKER_IMPORTER, "member", reportIdOf(A_ONLY_ID)))]);
  } catch (error) {
    out.push(["get_report_status", error instanceof OrderInputError ? error.message : `unexpected error ${(error as { code?: string }).code}`]);
  }
  try {
    out.push(["get_report_status:B-report", await run(a, (db) => findReport(db, a, MARKER_IMPORTER, "admin", reportIdOf(B_ONLY_ID)))]);
  } catch (error) {
    out.push(["get_report_status:B-report", error instanceof OrderInputError ? error.message : `unexpected error ${(error as { code?: string }).code}`]);
  }
  // Step 15: the events fallback tool and events/poll, from the start of A's outbox.
  out.push(["list_recent_events", await run(a, (db) => listRecentEvents(db, a, { limit: 50 }))]);
  out.push(["events/poll", await run(a, (db) => pollEvents(db, a, { name: "order.created", cursor: "0" }))]);
  // Step 16: the audit log (admins), whole and filtered by tool.
  out.push(["list_audit_log", await run(a, (db) => listAudit(db, a, { limit: 50 }))]);
  out.push(["list_audit_log:tool", await run(a, (db) => listAudit(db, a, { limit: 50, tool: "remove_member" }))]);
  // B's order id, guessed: must be "not found" for A.
  try {
    out.push(["get_order:B-order", await run(a, (db) => getOrder(db, a, `MK-${B_ONLY_ID}`))]);
  } catch (error) {
    out.push(["get_order:B-order", error instanceof OrderInputError ? error.message : `unexpected error ${(error as { code?: string }).code}`]);
  }
  // create_order with B's customer and product ids: must be "not found" for A.
  try {
    await run(a, (db) => createOrder(db, a, { customer_id: B_ONLY_ID, items: [{ product_id: 1, quantity: 1 }] }));
    out.push(["create_order:B-customer", "LEAK: an order was created with company B's customer"]);
  } catch (error) {
    out.push(["create_order:B-customer", error instanceof OrderInputError ? error.message : `unexpected error ${(error as { code?: string }).code}`]);
  }
  return out;
}

/**
 * Part 2, the tools. Calls every tool's data function as A through `run`,
 * and checks that no answer contains B's marker, and that A's own marker
 * shows up where it should (positive control).
 */
export async function toolMatrix(run: Runner, a: string): Promise<string[]> {
  const problems: string[] = [];
  let outputs: [string, unknown][];
  try {
    outputs = await callEveryTool(run, a);
  } catch (error) {
    return [`a tool failed outright for A (${(error as { code?: string }).code ?? (error as Error).message})`];
  }
  for (const [label, value] of outputs) {
    if (JSON.stringify(value).includes(B_MARKER)) problems.push(`LEAK ${label}: A's answer contains company B's data`);
    if ((label === "create_order:B-customer" || label === "get_order:B-order" || label === "get_import_status:B-import" || label === "get_report_status:B-report") && !String(value).includes("was not found")) problems.push(`${label}: ${JSON.stringify(value).slice(0, 200)}`);
  }
  const own = ["list_recent_events", "events/poll", "get_report_status", "get_import_status", "get_company_playbook", "show_order_form", "search_sales_policy", "find_products", "list_orders", "list_orders:customer", "get_sales_summary:customer", "get_sales_summary:product",
    // Step 19: the dashboard's own argument shapes (the form panel is show_order_form's call).
    "show_sales_dashboard:chart:customer", "show_sales_dashboard:chart:product", "show_sales_dashboard:table"];
  for (const label of own) {
    const value = outputs.find(([l]) => l === label)?.[1];
    if (!JSON.stringify(value).includes(A_MARKER)) problems.push(`${label}: A's answer is missing A's OWN data (positive control failed)`);
  }
  // Step 19: the KPI cards hold numbers only, so their positive control is A's marker
  // order (3 units, 2997) being counted in the 28-30 Nov totals at all.
  const kpi = outputs.find(([l]) => l === "show_sales_dashboard:kpi")?.[1] as { totals?: { orders?: number; units?: number } } | undefined;
  if (!kpi?.totals || !(Number(kpi.totals.orders) > 0) || !(Number(kpi.totals.units) >= 3)) problems.push("show_sales_dashboard:kpi: A's totals are empty (positive control failed)");
  // Step 16: the audit log holds no free text, so its marker is the user id.
  for (const label of ["list_audit_log", "list_audit_log:tool"]) {
    const value = JSON.stringify(outputs.find(([l]) => l === label)?.[1]);
    if (value.includes(`mk-user-${B_ONLY_ID}`)) problems.push(`LEAK ${label}: A's audit log shows company B's calls`);
    if (!value.includes(`mk-user-${A_ONLY_ID}`)) problems.push(`${label}: A's audit log is missing A's OWN row (positive control failed)`);
  }
  return problems;
}

/** Runs `fn` as the OWNER, who has BYPASSRLS: only the query's own org_id filter protects the data. */
export const ownerBypassRunner: Runner = (orgId, fn) =>
  withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      return await fn(db);
    } finally {
      await db.query("ROLLBACK");
    }
  });
