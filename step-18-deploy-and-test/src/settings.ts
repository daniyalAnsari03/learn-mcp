// Per-company settings (book lesson 19.11): each company's own rules without
// per-company code. Plain TypeScript: it gets something to run SQL on and the
// company from the verified token. Caching in KV happens at the edge (server.ts).

import { z } from "zod";
import { confirmationFields } from "./confirm";
import type { Queryable } from "./db";
import { assertSafeId } from "./tenant";

export const DEFAULT_SETTINGS = { currency: "PKR", fiscal_year_start_month: 7, sales_threshold: 100000 } as const;

export const companySettingsOutput = z.object({
  currency: z.string().describe("ISO currency code, e.g. PKR."),
  fiscal_year_start_month: z.number().describe("Month the fiscal year starts, 1 = January (Pakistan uses 7, July)."),
  sales_threshold: z.number().describe("Monthly sales target; months below it are flagged."),
  is_default: z.boolean().describe("true when the company never changed its settings."),
  updated_at: z.string().nullable(),
});
export type CompanySettings = z.output<typeof companySettingsOutput>;

export const updateSettingsInput = z
  .object({
    currency: z
      .string()
      .trim()
      .regex(/^[A-Za-z]{3}$/, "currency must be a 3-letter code such as PKR or USD")
      .transform((c) => c.toUpperCase())
      .optional()
      .describe("3-letter currency code, e.g. PKR, USD, AED."),
    fiscal_year_start_month: z.number().int().min(1).max(12).optional().describe("1 to 12; the month the fiscal year starts."),
    sales_threshold: z.number().min(0).max(1_000_000_000).optional().describe("Monthly sales target, 0 or more."),
    // Step 16: overwriting settings is confirmed by the user (confirm.ts).
    ...confirmationFields,
  })
  .refine((i) => i.currency !== undefined || i.fiscal_year_start_month !== undefined || i.sales_threshold !== undefined, {
    message: "Give at least one setting to change: currency, fiscal_year_start_month or sales_threshold.",
  });
export type UpdateSettingsInput = z.output<typeof updateSettingsInput>;

type Row = { currency: string; fiscal_year_start_month: number; sales_threshold: string | number; updated_at: Date | string };

function toSettings(row: Row | undefined): CompanySettings {
  if (!row) return { ...DEFAULT_SETTINGS, is_default: true, updated_at: null };
  return {
    currency: row.currency,
    fiscal_year_start_month: Number(row.fiscal_year_start_month),
    sales_threshold: Number(row.sales_threshold),
    is_default: false,
    updated_at: new Date(row.updated_at).toISOString(),
  };
}

export async function getSettings(db: Queryable, orgId: string): Promise<CompanySettings> {
  const company = assertSafeId("orgId", orgId);
  const { rows } = await db.query(
    "SELECT currency, fiscal_year_start_month, sales_threshold, updated_at FROM company_settings WHERE org_id = $1",
    [company],
  );
  return toSettings(rows[0] as Row | undefined);
}

/** Creates or changes the company's row. Only the fields given change. */
export async function updateSettings(db: Queryable, orgId: string, userId: string, input: UpdateSettingsInput): Promise<CompanySettings> {
  const company = assertSafeId("orgId", orgId);
  const { rows } = await db.query(
    `INSERT INTO company_settings (org_id, currency, fiscal_year_start_month, sales_threshold, updated_by)
     VALUES ($1, coalesce($2, $5), coalesce($3, $6::int), coalesce($4, $7::numeric), $8)
     ON CONFLICT (org_id) DO UPDATE SET
       currency = coalesce($2, company_settings.currency),
       fiscal_year_start_month = coalesce($3, company_settings.fiscal_year_start_month),
       sales_threshold = coalesce($4, company_settings.sales_threshold),
       updated_at = now(), updated_by = $8
     WHERE company_settings.org_id = $1
     RETURNING currency, fiscal_year_start_month, sales_threshold, updated_at`,
    [
      company,
      input.currency ?? null,
      input.fiscal_year_start_month ?? null,
      input.sales_threshold ?? null,
      DEFAULT_SETTINGS.currency,
      DEFAULT_SETTINGS.fiscal_year_start_month,
      DEFAULT_SETTINGS.sales_threshold,
      assertSafeId("userId", userId),
    ],
  );
  return toSettings(rows[0] as Row);
}

export function settingsAsText(s: CompanySettings): string {
  return `Currency ${s.currency}, fiscal year starts in month ${s.fiscal_year_start_month}, monthly sales threshold ${s.sales_threshold}${s.is_default ? " (defaults: never changed)" : ""}.`;
}
