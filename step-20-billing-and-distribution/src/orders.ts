// Production data tools for orders: list_orders (filters + cursor paging),
// get_sales_summary (totals by month, product or customer) and create_order
// (validated, one transaction). Plain TypeScript: each function gets
// something to run SQL on (see db.ts) and the company from the verified token.
//
// Two guards keep companies apart, on purpose:
//   1. every query here says org_id = $1, where $1 is the verified company;
//   2. row-level security in Postgres hides other companies' rows even if a
//      query forgets guard 1 (migration 0006).
// test/rls.test.ts proves both, and shows which planted bug each one catches.

import { z } from "zod";
import type { Queryable } from "./db";
import { linesCte } from "./sales";
import { assertSafeId } from "./tenant";
import { recordOrderEvents, type EventActor } from "./events";

// ---------------------------------------------------------------- shared

const isoDate = z.iso.date(); // YYYY-MM-DD, a real calendar date
const money = (n: unknown) => Math.round(Number(n) * 100) / 100;

/** Turns "50%" or "a_b" into a literal search, so the model cannot send LIKE wildcards. */
function contains(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

// ---------------------------------------------------------------- list_orders

export const PAGE_SIZE_MAX = 50;

// The cursor is the position of the last order on the page: its date and id.
// It is opaque to the model (base64url JSON) and checked strictly when it
// comes back. It is NOT a permission: the next page still runs with
// org_id = $1 and row-level security, so a made-up cursor can only move
// around inside the caller's own orders.
const cursorShape = z.object({ d: isoDate, id: z.string().min(1).max(50) }).strict();
type Cursor = z.output<typeof cursorShape>;

export function encodeCursor(c: Cursor): string {
  return btoa(JSON.stringify(c)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export function decodeCursor(raw: string): Cursor | null {
  try {
    const json = atob(raw.replace(/-/g, "+").replace(/_/g, "/"));
    const parsed = cursorShape.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export const listOrdersInput = z
  .object({
    from: isoDate.optional().describe("Only orders on or after this date, YYYY-MM-DD."),
    to: isoDate.optional().describe("Only orders on or before this date, YYYY-MM-DD."),
    customer: z.string().trim().min(1).max(100).optional().describe("Only orders from customers whose name or email contains this text (not case-sensitive)."),
    product: z.string().trim().min(1).max(100).optional().describe("Only orders that include a product whose name contains this text (not case-sensitive)."),
    page_size: z.number().int().min(1).max(PAGE_SIZE_MAX).default(20).describe(`How many orders per page, 1 to ${PAGE_SIZE_MAX}. Defaults to 20.`),
    cursor: z
      .string()
      .min(1)
      .max(200)
      .regex(/^[A-Za-z0-9_-]+$/)
      .optional()
      .describe("Leave out for the first page. To get the next page, pass next_cursor from the previous answer, with the same filters."),
  })
  .refine((i) => !i.from || !i.to || i.from <= i.to, { message: "from must be on or before to", path: ["from"] });
export type ListOrdersInput = z.output<typeof listOrdersInput>;

const orderRow = z.object({
  order_id: z.string(),
  order_date: z.string(),
  customer_id: z.number(),
  customer: z.string(),
  city: z.string(),
  lines: z.number().describe("Number of products in the order."),
  units: z.number(),
  total: z.number().describe("Order total in the company's currency (PKR in the sample data)."),
});

export const listOrdersOutput = z.object({
  orders: z.array(orderRow).describe("Newest first."),
  next_cursor: z.string().nullable().describe("Pass this as cursor to get the next page. null means this is the last page."),
  matching: z.object({
    orders: z.number().describe("How many orders match the filters, on all pages."),
    revenue: z.number().describe("Total revenue of all matching orders."),
  }),
});
export type ListOrdersResult = z.output<typeof listOrdersOutput>;

/** Thrown for a cursor that is not one we issued. The tool turns it into a recoverable error. */
export class BadCursorError extends Error {}

// $1 company, $2 from, $3 to, $4 customer pattern, $5 product pattern.
// Shared by the page query and the count query, so both always agree.
const ORDER_FILTER = `
    o.org_id = $1
    AND ($2::date IS NULL OR o.order_date >= $2::date)
    AND ($3::date IS NULL OR o.order_date <= $3::date)
    AND ($4::text IS NULL OR cu.name ILIKE $4 OR cu.email ILIKE $4)
    AND ($5::text IS NULL OR EXISTS (
      SELECT 1 FROM order_items AS fi JOIN products AS fp ON fp.org_id = fi.org_id AND fp.product_id = fi.product_id
      WHERE fi.org_id = $1 AND fi.order_id = o.order_id AND fp.name ILIKE $5))`;

/** Exported so the query check in test/rls.test.ts can run it with a planted bug. */
export const LIST_ORDERS_SQL = `
  SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.customer_id, cu.name AS customer, cu.city,
         count(i.product_id)::int AS lines, coalesce(sum(i.quantity), 0)::int AS units,
         coalesce(round(sum(i.quantity * i.unit_price), 2), 0)::float8 AS total
  FROM orders AS o
  JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
  LEFT JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
  WHERE ${ORDER_FILTER}
    AND ($6::date IS NULL OR (o.order_date, o.order_id) < ($6::date, $7::text))
  GROUP BY o.order_id, o.order_date, cu.customer_id, cu.name, cu.city
  ORDER BY o.order_date DESC, o.order_id DESC
  LIMIT $8`;

const COUNT_ORDERS_SQL = `
  SELECT count(*)::int AS orders, coalesce(round(sum(t.total), 2), 0)::float8 AS revenue
  FROM (
    SELECT (SELECT coalesce(sum(i.quantity * i.unit_price), 0) FROM order_items AS i WHERE i.org_id = $1 AND i.order_id = o.order_id) AS total
    FROM orders AS o
    JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
    WHERE ${ORDER_FILTER}
  ) AS t`;

export async function listOrders(db: Queryable, orgId: string, input: ListOrdersInput, sql = LIST_ORDERS_SQL): Promise<ListOrdersResult> {
  const company = assertSafeId("orgId", orgId);
  const after = input.cursor === undefined ? null : decodeCursor(input.cursor);
  if (input.cursor !== undefined && !after) throw new BadCursorError("That cursor is not valid.");
  const filters = [company, input.from ?? null, input.to ?? null, input.customer ? contains(input.customer) : null, input.product ? contains(input.product) : null];
  // Ask for one extra row: if it comes back, there is a next page.
  const page = await db.query(sql, [...filters, after?.d ?? null, after?.id ?? null, input.page_size + 1]);
  const rows = (page.rows as z.input<typeof orderRow>[]).map((r) => ({ ...r, total: money(r.total) }));
  const hasMore = rows.length > input.page_size;
  const orders = rows.slice(0, input.page_size);
  const last = orders.at(-1);
  const count = (await db.query(COUNT_ORDERS_SQL, filters)).rows[0] as { orders: number; revenue: number };
  return {
    orders,
    next_cursor: hasMore && last ? encodeCursor({ d: last.order_date, id: last.order_id }) : null,
    matching: { orders: count.orders, revenue: money(count.revenue) },
  };
}

export function ordersAsText(r: ListOrdersResult): string {
  if (r.orders.length === 0) return "No orders match these filters for your company.";
  const lines = r.orders.map((o) => `${o.order_date} ${o.order_id} | ${o.customer} (${o.city}) | ${o.lines} line(s), ${o.units} unit(s) | ${o.total}`);
  const more = r.next_cursor ? "More orders: call again with this cursor to see the next page." : "This is the last page.";
  return `${r.orders.length} of ${r.matching.orders} matching order(s), total revenue of all matching orders ${r.matching.revenue}.\n${lines.join("\n")}\n${more}`;
}

// ---------------------------------------------------------------- get_sales_summary

export const GROUPS = ["month", "product", "customer"] as const;

export const salesSummaryInput = z
  .object({
    group_by: z.enum(GROUPS).describe("Totals for each month, each product, or each customer."),
    from: isoDate.optional().describe("Only count orders on or after this date, YYYY-MM-DD."),
    to: isoDate.optional().describe("Only count orders on or before this date, YYYY-MM-DD."),
    limit: z.number().int().min(1).max(50).default(12).describe("How many groups to return, 1 to 50. Defaults to 12. Months come newest first; products and customers biggest revenue first."),
  })
  .refine((i) => !i.from || !i.to || i.from <= i.to, { message: "from must be on or before to", path: ["from"] });
export type SalesSummaryInput = z.output<typeof salesSummaryInput>;

export const salesSummaryOutput = z.object({
  group_by: z.enum(GROUPS),
  groups: z.array(
    z.object({
      key: z.string().describe("The month (YYYY-MM), product name or customer name."),
      id: z.number().nullable().describe("product_id or customer_id (use it in create_order); null for months."),
      orders: z.number(),
      units: z.number(),
      revenue: z.number(),
    }),
  ),
  totals: z.object({ orders: z.number(), units: z.number(), revenue: z.number() }).describe("Over ALL groups, not only the ones returned."),
  more_groups: z.number().describe("How many groups were left out by the limit."),
});
export type SalesSummary = z.output<typeof salesSummaryOutput>;

// $1 company, $2 from, $3 to: the same order lines as answer_business_question.
const RANGE_LINES = linesCte(`AND ($2::date IS NULL OR o.order_date >= $2::date)
      AND ($3::date IS NULL OR o.order_date <= $3::date)`);

const GROUP_SQL: Record<(typeof GROUPS)[number], string> = {
  month: `WITH ${RANGE_LINES}
    SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS key, NULL::int AS id,
           count(DISTINCT order_id)::int AS orders, sum(quantity)::int AS units, round(sum(amount), 2)::float8 AS revenue
    FROM lines GROUP BY 1 ORDER BY 1 DESC`,
  product: `WITH ${RANGE_LINES}
    SELECT p.name AS key, p.product_id AS id,
           count(DISTINCT l.order_id)::int AS orders, sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l JOIN products AS p ON p.org_id = $1 AND p.product_id = l.product_id
    GROUP BY p.product_id, p.name ORDER BY revenue DESC, key`,
  customer: `WITH ${RANGE_LINES}
    SELECT cu.name AS key, cu.customer_id AS id,
           count(DISTINCT l.order_id)::int AS orders, sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
    GROUP BY cu.customer_id, cu.name ORDER BY revenue DESC, key`,
};

export async function salesSummary(db: Queryable, orgId: string, input: SalesSummaryInput): Promise<SalesSummary> {
  const company = assertSafeId("orgId", orgId);
  // All groups are computed in SQL, but only `limit` of them travel back in
  // full; the rest are counted in the totals, to keep the answer small.
  const { rows } = await db.query(
    `WITH g AS (${GROUP_SQL[input.group_by]})
     SELECT (SELECT coalesce(json_agg(x), '[]'::json) FROM (SELECT * FROM g LIMIT $4) AS x)::text AS groups,
            (SELECT count(*) FROM g)::int AS n`,
    [company, input.from ?? null, input.to ?? null, input.limit],
  );
  const totals = (
    await db.query(
      `WITH ${RANGE_LINES}
       SELECT count(DISTINCT order_id)::int AS orders, coalesce(sum(quantity), 0)::int AS units, coalesce(round(sum(amount), 2), 0)::float8 AS revenue FROM lines`,
      [company, input.from ?? null, input.to ?? null],
    )
  ).rows[0] as { orders: number; units: number; revenue: number };
  const groups = (JSON.parse(rows[0].groups as string) as SalesSummary["groups"]).map((g) => ({ ...g, revenue: money(g.revenue) }));
  return { group_by: input.group_by, groups, totals: { ...totals, revenue: money(totals.revenue) }, more_groups: Math.max(0, Number(rows[0].n) - groups.length) };
}

export function summaryAsText(s: SalesSummary): string {
  if (s.groups.length === 0) return "No sales in this period for your company.";
  const lines = s.groups.map((g) => `${g.key}${g.id === null ? "" : ` (id ${g.id})`}: ${g.orders} order(s), ${g.units} unit(s), revenue ${g.revenue}`);
  const more = s.more_groups > 0 ? `\n…and ${s.more_groups} more ${s.group_by} group(s), included in the totals.` : "";
  return `Sales by ${s.group_by}. Totals: ${s.totals.orders} order(s), ${s.totals.units} unit(s), revenue ${s.totals.revenue}.\n${lines.join("\n")}${more}`;
}

// ---------------------------------------------------------------- create_order

export const createOrderInput = z.object({
  customer_id: z.number().int().positive().max(2_147_483_647).describe("The customer placing the order (customer_id from list_orders or get_sales_summary grouped by customer)."),
  items: z
    .array(
      z.object({
        product_id: z.number().int().positive().max(2_147_483_647).describe("product_id from get_sales_summary grouped by product."),
        quantity: z.number().int().min(1).max(10_000).describe("How many units, 1 to 10000."),
      }),
    )
    .min(1)
    .max(20)
    .refine((items) => new Set(items.map((i) => i.product_id)).size === items.length, {
      message: "Each product may appear only once; add the quantities together instead.",
    })
    .describe("1 to 20 products. The price is NOT an input: today's catalog price is copied into the order."),
  order_date: isoDate.optional().describe("The order date, YYYY-MM-DD. Leave out for today. Cannot be in the future."),
});
export type CreateOrderInput = z.output<typeof createOrderInput>;

export const createOrderOutput = z.object({
  order_id: z.string(),
  order_date: z.string(),
  customer: z.object({ customer_id: z.number(), name: z.string(), city: z.string() }),
  lines: z.array(z.object({ product_id: z.number(), product: z.string(), quantity: z.number(), unit_price: z.number(), amount: z.number() })),
  total: z.number(),
});
export type CreatedOrder = z.output<typeof createOrderOutput>;

/**
 * A problem the user can fix (unknown customer, unknown product, date in the
 * future). The tool shows the message to the model as a recoverable error.
 * The SAME message is used whether a row does not exist at all or belongs to
 * another company, so an error never reveals that another company's row exists.
 */
export class OrderInputError extends Error {}

/** Today in UTC, YYYY-MM-DD. */
export function todayUtc(now = new Date()): string {
  return now.toISOString().slice(0, 10);
}

/** A new order id, e.g. SO-W3F9A01BC. "W" marks orders written by the server. Random, so two requests never pick the same one. */
export function newOrderId(): string {
  return `SO-W${crypto.randomUUID().replace(/-/g, "").slice(0, 9).toUpperCase()}`;
}

/**
 * Creates one order with its lines. MUST run inside forTenant's transaction
 * (read-write): if any statement fails, Postgres rolls back all of them, so
 * there is never an order header without its lines.
 *
 * Step 15: it also writes the order's events to the outbox (order.created,
 * and sales.threshold_reached when the month reaches its target) in the SAME
 * transaction, so an order and its events commit or roll back together.
 * `actor` is who caused it (the tenant envelope's user and request).
 */
export async function createOrder(
  db: Queryable,
  orgId: string,
  input: CreateOrderInput,
  now = new Date(),
  orderId: string = newOrderId(),
  actor: EventActor = null,
): Promise<CreatedOrder> {
  const company = assertSafeId("orgId", orgId);
  // Step 11: submit_draft passes the id it reserved for the draft, so a retry
  // of the same draft hits the same primary key instead of a second order.
  if (!/^SO-[A-Z0-9]{10}$/.test(orderId)) throw new Error("Bad order id");
  const orderDate = input.order_date ?? todayUtc(now);
  if (orderDate > todayUtc(now)) throw new OrderInputError(`order_date ${orderDate} is in the future. Leave it out for today, or use a date up to ${todayUtc(now)}.`);

  const customer = (
    await db.query("SELECT customer_id, name, city FROM customers WHERE org_id = $1 AND customer_id = $2", [company, input.customer_id])
  ).rows[0] as { customer_id: number; name: string; city: string } | undefined;
  // Same words for "does not exist" and "belongs to another company" (RLS hides it either way).
  if (!customer) throw new OrderInputError(`Customer ${input.customer_id} was not found. Use get_sales_summary with group_by customer to see customer ids.`);

  const ids = input.items.map((i) => i.product_id);
  const products = (
    await db.query("SELECT product_id, name, list_price::float8 AS list_price FROM products WHERE org_id = $1 AND product_id = ANY($2::int[])", [company, ids])
  ).rows as { product_id: number; name: string; list_price: number }[];
  const missing = ids.filter((id) => !products.some((p) => p.product_id === id));
  if (missing.length > 0) {
    throw new OrderInputError(`Product(s) ${missing.join(", ")} were not found. Use get_sales_summary with group_by product to see product ids.`);
  }

  await db.query("INSERT INTO orders (org_id, order_id, order_date, customer_id) VALUES ($1, $2, $3::date, $4)", [company, orderId, orderDate, customer.customer_id]);
  // unit_price is copied from today's list_price INSIDE the database, in the
  // same statement, so the price on the order is exactly the catalog price at
  // the moment of the sale (the "copy on purpose" from step 5).
  const inserted = (
    await db.query(
      `INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
       SELECT $1, $2, p.product_id, x.quantity, p.list_price
       FROM unnest($3::int[], $4::int[]) AS x(product_id, quantity)
       JOIN products AS p ON p.org_id = $1 AND p.product_id = x.product_id
       RETURNING product_id, quantity, unit_price::float8 AS unit_price`,
      [company, orderId, ids, input.items.map((i) => i.quantity)],
    )
  ).rows as { product_id: number; quantity: number; unit_price: number }[];

  const lines = input.items.map((item) => {
    const row = inserted.find((r) => r.product_id === item.product_id)!;
    const name = products.find((p) => p.product_id === item.product_id)!.name;
    return { product_id: item.product_id, product: name, quantity: row.quantity, unit_price: row.unit_price, amount: money(row.quantity * row.unit_price) };
  });
  const created = { order_id: orderId, order_date: orderDate, customer, lines, total: money(lines.reduce((a, l) => a + l.amount, 0)) };
  await recordOrderEvents(db, company, created, actor);
  return created;
}

export function createdAsText(o: CreatedOrder): string {
  const lines = o.lines.map((l) => `- ${l.product} x ${l.quantity} @ ${l.unit_price} = ${l.amount}`);
  return `Created order ${o.order_id} on ${o.order_date} for ${o.customer.name} (${o.customer.city}). Total ${o.total}.\n${lines.join("\n")}`;
}

// ---------------------------------------------------------------- get_order (step 7)

export const getOrderInput = z.object({
  order_id: z
    .string()
    .trim()
    .min(1)
    .max(50)
    .regex(/^[A-Za-z0-9_-]+$/, "order_id is letters, digits, - and _ only, e.g. SO-1001")
    .describe("The order id, e.g. SO-1001 (from list_orders)."),
});

export const getOrderOutput = createOrderOutput;

/**
 * One order with its lines. "Not found" is the SAME error whether the id does
 * not exist or belongs to another company: a guessed id tells the caller nothing.
 */
export async function getOrder(db: Queryable, orgId: string, orderId: string): Promise<CreatedOrder> {
  const company = assertSafeId("orgId", orgId);
  const head = (
    await db.query(
      `SELECT o.order_id, to_char(o.order_date, 'YYYY-MM-DD') AS order_date, cu.customer_id, cu.name, cu.city
       FROM orders AS o JOIN customers AS cu ON cu.org_id = o.org_id AND cu.customer_id = o.customer_id
       WHERE o.org_id = $1 AND o.order_id = $2`,
      [company, orderId],
    )
  ).rows[0] as { order_id: string; order_date: string; customer_id: number; name: string; city: string } | undefined;
  if (!head) throw new OrderInputError(`Order ${orderId} was not found. Use list_orders to see your company's order ids.`);
  const lines = (
    await db.query(
      `SELECT i.product_id, p.name AS product, i.quantity, i.unit_price::float8 AS unit_price, round(i.quantity * i.unit_price, 2)::float8 AS amount
       FROM order_items AS i JOIN products AS p ON p.org_id = i.org_id AND p.product_id = i.product_id
       WHERE i.org_id = $1 AND i.order_id = $2 ORDER BY p.name`,
      [company, orderId],
    )
  ).rows as CreatedOrder["lines"];
  return {
    order_id: head.order_id,
    order_date: head.order_date,
    customer: { customer_id: head.customer_id, name: head.name, city: head.city },
    lines,
    total: money(lines.reduce((a, l) => a + l.amount, 0)),
  };
}

export function orderAsText(o: CreatedOrder): string {
  const lines = o.lines.map((l) => `- ${l.product} x ${l.quantity} @ ${l.unit_price} = ${l.amount}`);
  return `Order ${o.order_id} on ${o.order_date} for ${o.customer.name} (${o.customer.city}). Total ${o.total}.\n${lines.join("\n")}`;
}
