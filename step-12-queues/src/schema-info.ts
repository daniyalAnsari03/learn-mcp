// describe_schema: the tables, columns and keys, read from Postgres's own
// catalog so it always matches the real database. Returns no rows of data.

import { z } from "zod";
import type { Queryable } from "./db";

// The tables the model may learn about, and one line on what each holds.
// Anything else in the database (migration records, the 1NF work table) is left out.
const TABLES = [
  { schema: "public", name: "customers", about: "One row per customer of the company: name, email, current city." },
  { schema: "public", name: "categories", about: "One row per product category." },
  { schema: "public", name: "products", about: "One row per product, with its category and today's catalog price (list_price)." },
  { schema: "public", name: "orders", about: "One row per order: date and which customer placed it." },
  {
    schema: "public",
    name: "order_items",
    about: "One row per product in an order: quantity and unit_price, the price on the day of sale (a copy kept on purpose).",
  },
  { schema: "public", name: "policy_documents", about: "One row per policy document of the company (discounts, returns, credit terms)." },
  { schema: "public", name: "policy_passages", about: "One row per numbered rule of a policy document, with its line and its embedding, for search by meaning." },
  {
    schema: "staging",
    name: "flat_sales",
    about: "The old flat spreadsheet as it arrived, kept only to compare designs. Repeats customer and product details on every row.",
  },
] as const;

export const describeSchemaOutput = z.object({
  tables: z.array(
    z.object({
      table: z.string(),
      about: z.string(),
      columns: z.array(z.object({ name: z.string(), type: z.string(), nullable: z.boolean() })),
      primaryKey: z.string().nullable(),
      foreignKeys: z.array(z.string()),
      unique: z.array(z.string()),
      checks: z.array(z.string()),
    }),
  ),
  notes: z.array(z.string()),
});
export type SchemaDescription = z.output<typeof describeSchemaOutput>;

export async function describeSchema(db: Queryable): Promise<SchemaDescription> {
  const qualified = TABLES.map((t) => `${t.schema}.${t.name}`);
  const columns = await db.query<{ tbl: string; name: string; type: string; nullable: boolean }>(
    `SELECT table_schema || '.' || table_name AS tbl, column_name AS name, CASE WHEN data_type = 'USER-DEFINED' THEN udt_name ELSE data_type END AS type, is_nullable = 'YES' AS nullable
     FROM information_schema.columns
     WHERE table_schema || '.' || table_name = ANY($1::text[])
     ORDER BY tbl, ordinal_position`,
    [qualified],
  );
  const constraints = await db.query<{ tbl: string; kind: string; def: string }>(
    `SELECT n.nspname || '.' || c.relname AS tbl, k.contype AS kind, pg_get_constraintdef(k.oid) AS def
     FROM pg_constraint AS k
     JOIN pg_class AS c ON c.oid = k.conrelid
     JOIN pg_namespace AS n ON n.oid = c.relnamespace
     WHERE n.nspname || '.' || c.relname = ANY($1::text[])
     ORDER BY tbl, k.contype, def`,
    [qualified],
  );
  return {
    tables: TABLES.map((t) => {
      const key = `${t.schema}.${t.name}`;
      const mine = constraints.rows.filter((k) => k.tbl === key);
      const of = (kind: string) => mine.filter((k) => k.kind === kind).map((k) => k.def);
      return {
        table: t.schema === "public" ? t.name : key,
        about: t.about,
        columns: columns.rows.filter((c) => c.tbl === key).map(({ name, type, nullable }) => ({ name, type, nullable })),
        primaryKey: of("p")[0] ?? null,
        foreignKeys: of("f"),
        unique: of("u"),
        checks: of("c"),
      };
    }),
    notes: [
      "Every business table has org_id (the company), and org_id is part of every primary and foreign key, so a row can never point at another company's row.",
      "The design is in third normal form: each fact is stored once, in the table it describes.",
      "order_items.unit_price copies the price on the day of sale on purpose, so old orders keep their real price when products.list_price changes.",
    ],
  };
}

export function schemaAsText(schema: SchemaDescription): string {
  const lines = schema.tables.map((t) => {
    const cols = t.columns.map((c) => c.name).join(", ");
    const fks = t.foreignKeys.length ? `; ${t.foreignKeys.join("; ")}` : "";
    return `- ${t.table} (${cols}) ${t.primaryKey ?? ""}${fks}`;
  });
  return `${lines.join("\n")}\n${schema.notes.join("\n")}`;
}
