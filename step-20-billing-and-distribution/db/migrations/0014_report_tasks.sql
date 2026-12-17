-- 0014: REPORTS AS MCP TASKS (step 14, the Tasks extension)
--
-- Step 14 exposes each sales-report Workflow run as an MCP task (the task id
-- IS the report id). Three additions to sales_reports:
--   * first_year: a report may now cover up to 3 years (first_year..year).
--     NULL means one year (first_year = year), so step 13 rows stay valid.
--   * status 'confirming': a report over more than one year waits for the
--     user to confirm its size (the task's input_required status), and
--     'cancelled': the user said no, cancelled the task, or was removed while
--     it waited. input_key and size_lines describe the open question.
--   * updated_at: the task's lastUpdatedAt, kept by a trigger on every UPDATE.
--
-- Additive (columns, a wider CHECK, a trigger). Row-level security and the
-- grants from 0013 stay as they are.

ALTER TABLE sales_reports
  ADD COLUMN first_year integer,
  ADD COLUMN input_key  text CHECK (input_key ~ '^confirm-RPT-[0-9A-F]{12}$'),
  ADD COLUMN size_lines integer CHECK (size_lines >= 0),
  ADD COLUMN updated_at timestamptz NOT NULL DEFAULT now(),
  ADD CONSTRAINT sales_reports_years CHECK (first_year IS NULL OR (first_year <= year AND year - first_year <= 2));

ALTER TABLE sales_reports DROP CONSTRAINT sales_reports_status_check;
ALTER TABLE sales_reports ADD CONSTRAINT sales_reports_status_check
  CHECK (status IN ('running', 'confirming', 'awaiting_approval', 'published', 'refused', 'expired', 'failed', 'cancelled'));

-- lastUpdatedAt for the task: set on every change, whoever makes it.
CREATE FUNCTION sales_reports_touch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;
CREATE TRIGGER sales_reports_touch BEFORE UPDATE ON sales_reports
  FOR EACH ROW EXECUTE FUNCTION sales_reports_touch();
