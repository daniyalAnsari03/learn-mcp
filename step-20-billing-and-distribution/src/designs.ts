// compare_designs: asks the SAME question of the old flat spreadsheet
// (staging.flat_sales) and of the normalized tables, and lists what the flat
// design gets wrong. Fixed SQL only, always filtered by the caller's company.

import { z } from "zod";
import type { Queryable } from "./db";
import { assertSafeId } from "./tenant";

export const COMPARISONS = {
  customer_cities: "Does each customer have exactly one city and one name?",
  total_revenue: "What is the total revenue?",
  product_prices: "What does each product cost?",
  category_names: "Which product categories are there?",
} as const;

export type ComparisonName = keyof typeof COMPARISONS;
const NAMES = Object.keys(COMPARISONS) as [ComparisonName, ...ComparisonName[]];

export const compareDesignsInput = z.object({
  question: z.enum(NAMES).describe(
    "Which question to ask both designs:\n" + Object.entries(COMPARISONS).map(([name, text]) => `- ${name}: ${text}`).join("\n"),
  ),
});

const cell = z.union([z.string(), z.number(), z.null()]);
const side = z.object({ summary: z.string(), rows: z.array(z.record(z.string(), cell)) });
export const compareDesignsOutput = z.object({
  question: z.enum(NAMES),
  asked: z.string(),
  flat: side.describe("The answer from the old flat spreadsheet (staging.flat_sales)."),
  normalized: side.describe("The answer from the 3NF tables (customers, categories, products, orders, order_items)."),
  anomalies: z.array(z.string()).describe("What the flat design gets wrong, in plain words."),
});
export type CompareDesignsResult = z.output<typeof compareDesignsOutput>;

type Row = Record<string, string | number | null>;
const MULTI = "'%|%'"; // a cell holding several values, e.g. 'Rice | Oil'

async function rows(db: Queryable, sql: string, orgId: string): Promise<Row[]> {
  return (await db.query(sql, [orgId])).rows as Row[];
}

export async function compareDesigns(db: Queryable, orgId: string, question: ComparisonName): Promise<CompareDesignsResult> {
  const company = assertSafeId("orgId", orgId);
  const asked = COMPARISONS[question];

  if (question === "customer_cities") {
    // Flat: the same email shows up with different cities or names on different rows.
    const flat = await rows(
      db,
      `SELECT customer_email AS email,
              string_agg(DISTINCT customer_name, ' / ') AS names, string_agg(DISTINCT customer_city, ' / ') AS cities,
              count(*)::int AS spreadsheet_rows
       FROM staging.flat_sales WHERE org_id = $1
       GROUP BY customer_email
       HAVING count(DISTINCT customer_city) > 1 OR count(DISTINCT customer_name) > 1
       ORDER BY customer_email`,
      company,
    );
    const emails = flat.map((r) => String(r.email));
    const normalized = (
      await db.query("SELECT email, name, city FROM customers WHERE org_id = $1 AND email = ANY($2::text[]) ORDER BY email", [company, emails])
    ).rows as Row[];
    const total = (await rows(db, "SELECT count(*)::int AS n FROM customers WHERE org_id = $1", company))[0]?.n ?? 0;
    return {
      question,
      asked,
      flat: { summary: `${flat.length} customer(s) have more than one city or name in the spreadsheet.`, rows: flat },
      normalized: { summary: `customers has ${total} rows, one per customer, so each has exactly one name and one city.`, rows: normalized },
      anomalies: flat.map(
        (r) =>
          `Update anomaly: ${r.email} is stored on ${r.spreadsheet_rows} rows with names "${r.names}" and cities "${r.cities}". When the customer moved or the name was corrected, only some rows were changed, so the spreadsheet now disagrees with itself.`,
      ),
    };
  }

  if (question === "total_revenue") {
    // Flat: a cell such as '1450 | 620' is text, so it cannot be multiplied or summed.
    const flat = await rows(
      db,
      `SELECT count(*)::int AS spreadsheet_rows,
              count(*) FILTER (WHERE unit_price LIKE ${MULTI})::int AS rows_that_cannot_be_summed,
              coalesce(round(sum(unit_price::numeric * quantity::numeric) FILTER (WHERE unit_price NOT LIKE ${MULTI}), 2), 0)::float8 AS revenue_from_summable_rows
       FROM staging.flat_sales WHERE org_id = $1`,
      company,
    );
    const normalized = await rows(
      db,
      `SELECT count(DISTINCT order_id)::int AS orders, count(*)::int AS order_lines,
              coalesce(round(sum(quantity * unit_price), 2), 0)::float8 AS revenue
       FROM order_items WHERE org_id = $1`,
      company,
    );
    const f = flat[0]!;
    const n = normalized[0]!;
    const missing = Math.round((Number(n.revenue) - Number(f.revenue_from_summable_rows)) * 100) / 100;
    return {
      question,
      asked,
      flat: { summary: `A simple SUM over the spreadsheet gives ${f.revenue_from_summable_rows}.`, rows: flat },
      normalized: { summary: `order_items gives ${n.revenue}.`, rows: normalized },
      anomalies:
        Number(f.rows_that_cannot_be_summed) > 0
          ? [
              `1NF problem: ${f.rows_that_cannot_be_summed} spreadsheet row(s) hold several products, prices and quantities in one cell (like "1450 | 620"). They are text, so the flat total silently leaves out ${missing}.`,
            ]
          : [],
    };
  }

  if (question === "product_prices") {
    // Flat: the price is typed on every row, so one product shows many prices
    // and you cannot tell the catalog price from the price on the day of sale.
    const flat = await rows(
      db,
      `SELECT product_name AS product, string_agg(DISTINCT unit_price, ' / ') AS prices_seen, count(*)::int AS spreadsheet_rows
       FROM staging.flat_sales WHERE org_id = $1 AND product_name NOT LIKE ${MULTI}
       GROUP BY product_name HAVING count(DISTINCT unit_price) > 1 ORDER BY product_name`,
      company,
    );
    const normalized = await rows(
      db,
      `SELECT p.name AS product, p.list_price::float8 AS catalog_price,
              string_agg(DISTINCT i.unit_price::text, ' / ') AS prices_charged
       FROM products AS p JOIN order_items AS i ON i.org_id = p.org_id AND i.product_id = p.product_id
       WHERE p.org_id = $1
       GROUP BY p.product_id, p.name, p.list_price HAVING count(DISTINCT i.unit_price) > 1 ORDER BY p.name`,
      company,
    );
    return {
      question,
      asked,
      flat: { summary: `${flat.length} product(s) show more than one price in the spreadsheet, with no way to tell which is current.`, rows: flat },
      normalized: {
        summary: "products.list_price holds today's price once. order_items.unit_price keeps the price charged on the day of each sale, a copy on purpose so old orders never change.",
        rows: normalized,
      },
      anomalies: flat.map(
        (r) => `Update anomaly: ${r.product} appears with prices ${r.prices_seen}. To change the price you must edit many rows, and old orders would change too.`,
      ),
    };
  }

  // category_names
  const flat = await rows(
    db,
    `SELECT category AS category_cell, count(*)::int AS spreadsheet_rows
     FROM staging.flat_sales WHERE org_id = $1 GROUP BY category ORDER BY category`,
    company,
  );
  const normalized = await rows(
    db,
    `SELECT c.name AS category, count(p.product_id)::int AS products
     FROM categories AS c LEFT JOIN products AS p ON p.org_id = c.org_id AND p.category_id = c.category_id
     WHERE c.org_id = $1 GROUP BY c.category_id, c.name ORDER BY c.name`,
    company,
  );
  const anomalies: string[] = [];
  const multi = flat.filter((r) => String(r.category_cell).includes("|"));
  if (multi.length > 0) anomalies.push(`1NF problem: ${multi.length} different cell value(s) hold several categories at once, such as "${multi[0]!.category_cell}".`);
  // Split every cell into single names, then look for names the categories table does not have.
  const names = new Set(flat.flatMap((r) => String(r.category_cell).split("|").map((n) => n.trim())));
  const normalizedNames = new Set(normalized.map((r) => String(r.category)));
  const strays = [...names].filter((name) => !normalizedNames.has(name)).sort();
  if (strays.length > 0) {
    anomalies.push(
      `Update anomaly: the spreadsheet spells some categories differently (${strays.join(", ")}), so a report grouped by category splits one category into two.`,
    );
  }
  return {
    question,
    asked,
    flat: { summary: `${flat.length} different category cell values in the spreadsheet.`, rows: flat },
    normalized: { summary: `categories has ${normalized.length} rows, each spelled once.`, rows: normalized },
    anomalies,
  };
}

export function comparisonAsText(result: CompareDesignsResult): string {
  const anomalies = result.anomalies.length ? result.anomalies.map((a) => `- ${a}`).join("\n") : "- No anomalies found for your company's data.";
  return `${result.asked}\nFlat spreadsheet: ${result.flat.summary}\nNormalized tables: ${result.normalized.summary}\nAnomalies:\n${anomalies}`;
}
