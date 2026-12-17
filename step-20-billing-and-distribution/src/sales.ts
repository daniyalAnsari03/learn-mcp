// Ten named business questions, each a FIXED SQL query that we wrote and
// reviewed. The model only picks a question name and a few typed filters; it
// never sends SQL. Every query filters on org_id = $1, and $1 is always the
// company from the verified token, never something from tool input.
//
// Plain TypeScript: it gets something to run SQL on (see db.ts) and knows
// nothing about Cloudflare, so tests can run it against a real Postgres.

import { z } from "zod";
import type { Queryable } from "./db";
import { assertSafeId } from "./tenant";

export const QUESTIONS = {
  monthly_revenue: "Revenue and number of orders for each month.",
  top_products: "Products that brought in the most revenue.",
  top_products_by_quantity: "Products sold in the largest quantities (units).",
  best_customers: "Customers who spent the most, with their city and number of orders.",
  revenue_by_category: "Revenue for each product category.",
  revenue_by_city: "Revenue for each customer city.",
  average_order_value: "Number of orders, total revenue and the average order value.",
  repeat_customers: "Customers ranked by how many orders they placed, with their first and last order dates.",
  quiet_customers: "Customers whose last order was more than 60 days before the company's latest order (people to call). Ignores the year and month filters.",
  price_history: "Products sold at more than one price, with today's catalog price and the prices actually charged.",
} as const;

export type QuestionName = keyof typeof QUESTIONS;
const QUESTION_NAMES = Object.keys(QUESTIONS) as [QuestionName, ...QuestionName[]];
const TEXT_ONLY = new Set<string>(["monthly_revenue", "top_products", "best_customers"]);
const DASHBOARD_HINT =
  " Text only, one question. If the user wants totals or headline figures together with this ranking or trend, choose show_sales_dashboard (panels kpi and chart) instead.";

export const businessQuestionInput = z
  .object({
    // The hint is added only here, not in QUESTIONS, because QUESTIONS is also
    // the answer's description. It steers the model to the dashboard when the
    // user also wants totals or a chart (Claude eval cases E02 to E04).
    question: z.enum(QUESTION_NAMES).describe(
      "Which question to answer:\n" +
        Object.entries(QUESTIONS)
          .map(([name, text]) => `- ${name}: ${text}${TEXT_ONLY.has(name) ? DASHBOARD_HINT : ""}`)
          .join("\n"),
    ),
    year: z.number().int().min(2000).max(2100).optional().describe("Only count orders from this year, e.g. 2026. Leave out for all years."),
    month: z.number().int().min(1).max(12).optional().describe("Only count orders from this month (1 = January). Needs year as well."),
    limit: z.number().int().min(1).max(20).default(5).describe("For ranked lists: how many rows to return, 1 to 20. Defaults to 5."),
  })
  .refine((input) => input.month === undefined || input.year !== undefined, {
    message: "month needs year as well, e.g. year 2026 and month 11 for November 2026",
    path: ["month"],
  });

export type BusinessQuestionInput = z.output<typeof businessQuestionInput>;

const cell = z.union([z.string(), z.number(), z.null()]);
export const businessAnswerOutput = z.object({
  question: z.enum(QUESTION_NAMES),
  description: z.string().describe("What this answer shows."),
  filters: z.object({ year: z.number().nullable(), month: z.number().nullable() }),
  columns: z.array(z.string()),
  rows: z.array(z.record(z.string(), cell)).describe("Amounts are in the company's currency (PKR in the sample data)."),
});
export type BusinessAnswer = z.output<typeof businessAnswerOutput>;

/**
 * The order lines of ONE company ($1), with a date filter. Shared by
 * answer_business_question (year/month) and get_sales_summary (date range),
 * so both always count revenue the same way: quantity * unit_price per line.
 */
export function linesCte(dateFilter: string): string {
  return `
  lines AS (
    SELECT o.order_id, o.order_date, o.customer_id, i.product_id, i.quantity, i.unit_price, i.quantity * i.unit_price AS amount
    FROM orders AS o
    JOIN order_items AS i ON i.org_id = o.org_id AND i.order_id = o.order_id
    WHERE o.org_id = $1
      ${dateFilter}
  )`;
}

// $1 = company, $2 = year or null, $3 = month or null.
const LINES = linesCte(`AND ($2::int IS NULL OR extract(year FROM o.order_date) = $2::int)
      AND ($3::int IS NULL OR extract(month FROM o.order_date) = $3::int)`);

// Each query says which parameters it takes, always in this order:
//   "filters"       $1 company, $2 year, $3 month
//   "ranked"        $1 company, $2 year, $3 month, $4 limit
//   "company+limit" $1 company, $2 limit
// Money is rounded to 2 places.
type Query = { params: "filters" | "ranked" | "company+limit"; sql: string };

const SQL: Record<QuestionName, Query> = {
  monthly_revenue: { params: "filters", sql: `WITH ${LINES}
    SELECT to_char(date_trunc('month', order_date), 'YYYY-MM') AS month,
           count(DISTINCT order_id)::int AS orders, round(sum(amount), 2)::float8 AS revenue
    FROM lines GROUP BY 1 ORDER BY 1` },

  top_products: { params: "ranked", sql: `WITH ${LINES}
    SELECT p.name AS product, c.name AS category, sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l
    JOIN products AS p ON p.org_id = $1 AND p.product_id = l.product_id
    JOIN categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
    GROUP BY p.name, c.name ORDER BY revenue DESC, product LIMIT $4` },

  top_products_by_quantity: { params: "ranked", sql: `WITH ${LINES}
    SELECT p.name AS product, sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l
    JOIN products AS p ON p.org_id = $1 AND p.product_id = l.product_id
    GROUP BY p.name ORDER BY units DESC, product LIMIT $4` },

  best_customers: { params: "ranked", sql: `WITH ${LINES}
    SELECT cu.name AS customer, cu.city, count(DISTINCT l.order_id)::int AS orders, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l
    JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
    GROUP BY cu.customer_id, cu.name, cu.city ORDER BY revenue DESC, customer LIMIT $4` },

  revenue_by_category: { params: "filters", sql: `WITH ${LINES}
    SELECT c.name AS category, sum(l.quantity)::int AS units, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l
    JOIN products AS p ON p.org_id = $1 AND p.product_id = l.product_id
    JOIN categories AS c ON c.org_id = $1 AND c.category_id = p.category_id
    GROUP BY c.name ORDER BY revenue DESC` },

  revenue_by_city: { params: "filters", sql: `WITH ${LINES}
    SELECT cu.city, count(DISTINCT cu.customer_id)::int AS customers, round(sum(l.amount), 2)::float8 AS revenue
    FROM lines AS l
    JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
    GROUP BY cu.city ORDER BY revenue DESC` },

  average_order_value: { params: "filters", sql: `WITH ${LINES}
    SELECT count(DISTINCT order_id)::int AS orders, coalesce(round(sum(amount), 2), 0)::float8 AS revenue,
           coalesce(round(sum(amount) / nullif(count(DISTINCT order_id), 0), 2), 0)::float8 AS average_order_value
    FROM lines` },

  repeat_customers: { params: "ranked", sql: `WITH ${LINES}
    SELECT cu.name AS customer, count(DISTINCT l.order_id)::int AS orders,
           to_char(min(l.order_date), 'YYYY-MM-DD') AS first_order, to_char(max(l.order_date), 'YYYY-MM-DD') AS last_order
    FROM lines AS l
    JOIN customers AS cu ON cu.org_id = $1 AND cu.customer_id = l.customer_id
    GROUP BY cu.customer_id, cu.name ORDER BY orders DESC, customer LIMIT $4` },

  // Uses all of the company's history on purpose, so it takes no year or month.
  quiet_customers: { params: "company+limit", sql: `WITH latest AS (SELECT max(order_date) AS day FROM orders WHERE org_id = $1)
    SELECT cu.name AS customer, cu.city, to_char(max(o.order_date), 'YYYY-MM-DD') AS last_order,
           ((SELECT day FROM latest) - max(o.order_date))::int AS days_quiet
    FROM customers AS cu
    JOIN orders AS o ON o.org_id = cu.org_id AND o.customer_id = cu.customer_id
    WHERE cu.org_id = $1
    GROUP BY cu.customer_id, cu.name, cu.city
    HAVING (SELECT day FROM latest) - max(o.order_date) > 60
    ORDER BY days_quiet DESC LIMIT $2` },

  price_history: { params: "ranked", sql: `WITH ${LINES}
    SELECT p.name AS product, p.list_price::float8 AS catalog_price,
           min(l.unit_price)::float8 AS lowest_price_charged, max(l.unit_price)::float8 AS highest_price_charged,
           count(DISTINCT l.unit_price)::int AS different_prices
    FROM lines AS l
    JOIN products AS p ON p.org_id = $1 AND p.product_id = l.product_id
    GROUP BY p.product_id, p.name, p.list_price
    HAVING count(DISTINCT l.unit_price) > 1 OR min(l.unit_price) <> p.list_price
    ORDER BY p.name LIMIT $4` },
};

/** Runs one named question for ONE company. orgId must come from the verified token. */
export async function answerBusinessQuestion(db: Queryable, orgId: string, input: BusinessQuestionInput): Promise<BusinessAnswer> {
  const company = assertSafeId("orgId", orgId);
  const { params, sql } = SQL[input.question];
  const filters = [company, input.year ?? null, input.month ?? null];
  const values = params === "filters" ? filters : params === "ranked" ? [...filters, input.limit] : [company, input.limit];
  const result = await db.query(sql, values);
  return {
    question: input.question,
    description: QUESTIONS[input.question],
    filters: { year: input.year ?? null, month: input.month ?? null },
    columns: result.fields.map((f) => f.name),
    rows: result.rows as Record<string, string | number | null>[],
  };
}

/** A short plain-text table for clients that only show text. */
export function answerAsText(answer: BusinessAnswer): string {
  if (answer.rows.length === 0) {
    return `No sales match this question for your company${answer.filters.year ? ` in ${answer.filters.year}${answer.filters.month ? `-${String(answer.filters.month).padStart(2, "0")}` : ""}` : ""}. Try without the year or month filter.`;
  }
  const header = answer.columns.join(" | ");
  const lines = answer.rows.map((row) => answer.columns.map((c) => String(row[c] ?? "")).join(" | "));
  return `${answer.description}\n${header}\n${lines.join("\n")}`;
}
