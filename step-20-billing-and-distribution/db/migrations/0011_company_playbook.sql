-- 0011: COMPANY PLAYBOOK (step 10, book lessons 20.11 and 20.12)
--
-- One row per company: the settings the server renders into that company's
-- own `company-playbook` skill. An admin changes them with the admin-only
-- update_company_playbook tool. They are stored as plain DATA (numbers and
-- short strings in JSON arrays), never as instructions: the server puts them
-- in the skill as quoted JSON under a fixed heading. No row = no playbook yet.
-- Same row-level security as every business table.

CREATE TABLE company_playbook (
  org_id          text PRIMARY KEY,
  -- [{ "metric": "monthly_revenue", "target": 250000 }, ...] (at most 6)
  sales_targets   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sales_targets) = 'array' AND jsonb_array_length(sales_targets) <= 6),
  -- [{ "product": "Basmati Rice 5kg", "terms": "Minimum 10 bags per order" }, ...] (at most 10)
  product_terms   jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(product_terms) = 'array' AND jsonb_array_length(product_terms) <= 10),
  -- ["Orders over 50,000 need the sales manager's OK", ...] (at most 8)
  sign_off_steps  jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(sign_off_steps) = 'array' AND jsonb_array_length(sign_off_steps) <= 8),
  -- A hard cap on the whole row, whatever the tool's own limits say.
  CHECK (length(sales_targets::text) + length(product_terms::text) + length(sign_off_steps::text) <= 6000),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  updated_by      text NOT NULL
);

ALTER TABLE company_playbook ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_playbook FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_playbook FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server may read, create and change its company's row; never delete or truncate.
GRANT SELECT, INSERT, UPDATE ON company_playbook TO stockroom_app;
REVOKE TRUNCATE ON company_playbook FROM PUBLIC, CURRENT_USER;
