-- 0008: PER-COMPANY SETTINGS (step 7, book lesson 19.11)
--
-- One row per company: its own rules without per-company code. The server
-- reads them through forTenant (cached in KV under org:<orgId>:settings) and
-- an admin changes them with update_company_settings. No row means defaults.
-- Same row-level security as every business table.

CREATE TABLE company_settings (
  org_id                   text PRIMARY KEY,
  currency                 text NOT NULL DEFAULT 'PKR' CHECK (currency ~ '^[A-Z]{3}$'),
  fiscal_year_start_month  integer NOT NULL DEFAULT 7 CHECK (fiscal_year_start_month BETWEEN 1 AND 12),
  sales_threshold          numeric(12, 2) NOT NULL DEFAULT 100000 CHECK (sales_threshold >= 0),
  updated_at               timestamptz NOT NULL DEFAULT now(),
  updated_by               text NOT NULL
);

ALTER TABLE company_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_settings FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_settings FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server may read, create and change its company's row; never delete or truncate.
GRANT SELECT, INSERT, UPDATE ON company_settings TO stockroom_app;
REVOKE TRUNCATE ON company_settings FROM PUBLIC, CURRENT_USER;
