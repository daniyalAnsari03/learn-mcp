-- 0013: SALES REPORTS (step 13, Cloudflare Workflows)
--
-- start_sales_report records ONE row here and starts a generate_sales_report
-- Workflow run whose instance id is the same report_id. The Workflow reads a
-- year of orders in pages, computes the totals, saves them in `summary`, then
-- waits for an admin's approval before it publishes the report.
--
-- This row is ALSO the ownership record of the run: the status and approve
-- tools look the report up here first (company + row-level security), and
-- only then ask Cloudflare about the Workflow instance. A run id from another
-- company is "not found" before Cloudflare is ever asked.
--
-- Every write the Workflow makes is a guarded UPDATE ("... WHERE status =
-- 'running'"), so a step that is retried writes the same values again or
-- nothing at all: safe to repeat.
--
-- Additive only (one new table).

CREATE TABLE sales_reports (
  org_id          text NOT NULL,
  -- RPT- plus 12 upper-case hex characters, made by the server. Also the
  -- Workflow instance id.
  report_id       text NOT NULL CHECK (report_id ~ '^RPT-[0-9A-F]{12}$'),
  -- Who asked for it, from the verified token, and the request that did.
  requested_by    text NOT NULL,
  request_id      text NOT NULL,
  -- The calendar year the report covers.
  year            integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  -- running -> awaiting_approval -> published,
  -- or refused (someone lost the right; see stop_reason),
  -- or expired (nobody approved in time), or failed (a step kept failing).
  status          text NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'awaiting_approval', 'published', 'refused', 'expired', 'failed')),
  -- What the run is doing now, in words, for get_report_status.
  stage           text NOT NULL DEFAULT 'starting' CHECK (length(stage) <= 100),
  -- The finished totals (by month, top products, top customers), small JSON.
  summary         jsonb CHECK (summary IS NULL OR pg_column_size(summary) <= 20000),
  approved_by     text,
  stop_reason     text CHECK (length(stop_reason) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  computed_at     timestamptz,
  published_at    timestamptz,
  PRIMARY KEY (org_id, report_id),
  CHECK (status <> 'published' OR (summary IS NOT NULL AND approved_by IS NOT NULL AND published_at IS NOT NULL))
);

CREATE INDEX sales_reports_latest ON sales_reports (org_id, requested_by, created_at DESC);

-- Same row-level security as every business table.
ALTER TABLE sales_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_reports FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON sales_reports FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server records a report and updates its progress. Never DELETE or TRUNCATE.
GRANT SELECT, INSERT, UPDATE ON sales_reports TO stockroom_app;
REVOKE TRUNCATE ON sales_reports FROM PUBLIC, CURRENT_USER;
