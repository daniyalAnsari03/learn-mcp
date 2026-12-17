-- 0012: BULK ORDER IMPORTS (step 12, Cloudflare Queues)
--
-- bulk_import_orders records ONE row in imports, then puts the CSV rows on a
-- queue in batches of 50. The Worker's queue consumer writes one import_rows
-- row per CSV row it has dealt with: 'imported' (with the order it made) or
-- 'failed' (with a reason). get_import_status reads both tables.
--
-- IDEMPOTENT BY DESIGN. Queues deliver AT LEAST once, so a batch can arrive
-- twice. The primary key (org_id, import_id, row_number) means a row can be
-- recorded only once, and the consumer writes the order and its import_rows
-- row in the SAME transaction: either both exist or neither does. A retried
-- batch finds the row already recorded and skips it, so it never makes a
-- second order.
--
-- Additive only (two new tables), so the earlier steps that share these
-- databases (see wrangler.jsonc) keep working unchanged.

CREATE TABLE imports (
  org_id          text NOT NULL,
  -- IMP- plus 12 upper-case hex characters, made by the server.
  import_id       text NOT NULL CHECK (import_id ~ '^IMP-[0-9A-F]{12}$'),
  -- The user who started it, from the verified token. The consumer re-checks
  -- that this user is STILL an admin of the company before every batch.
  started_by      text NOT NULL,
  -- The request that started it (the tenant envelope's requestId), for logs.
  request_id      text NOT NULL,
  -- queued -> running -> finished, or refused (the starter lost the right to
  -- import, see refused_reason), or failed (it could not be queued at all).
  status          text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'running', 'finished', 'refused', 'failed')),
  total_rows      integer NOT NULL CHECK (total_rows BETWEEN 1 AND 1000),
  total_batches   integer NOT NULL CHECK (total_batches BETWEEN 1 AND 20),
  refused_reason  text CHECK (length(refused_reason) <= 300),
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  PRIMARY KEY (org_id, import_id)
);

CREATE TABLE import_rows (
  org_id      text NOT NULL,
  import_id   text NOT NULL,
  -- The line number in the CSV file (the header is line 1), so the user can find it.
  row_number  integer NOT NULL CHECK (row_number BETWEEN 2 AND 100000),
  outcome     text NOT NULL CHECK (outcome IN ('imported', 'failed')),
  -- The order made from this row ('imported' only).
  order_id    text,
  -- Why it failed ('failed' only): a short code to group by, and a sentence.
  reason_code text CHECK (reason_code ~ '^[a-z_]{1,30}$'),
  reason      text CHECK (length(reason) <= 300),
  recorded_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, import_id, row_number),
  FOREIGN KEY (org_id, import_id) REFERENCES imports (org_id, import_id),
  CHECK ((outcome = 'imported' AND order_id IS NOT NULL AND reason IS NULL)
      OR (outcome = 'failed' AND order_id IS NULL AND reason IS NOT NULL AND reason_code IS NOT NULL))
);

-- Same row-level security as every business table: the company comes from
-- app.tenant_id, set per transaction by forTenant(). No company set = no rows.
ALTER TABLE imports     ENABLE ROW LEVEL SECURITY;
ALTER TABLE imports     FORCE ROW LEVEL SECURITY;
ALTER TABLE import_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE import_rows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON imports FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON import_rows FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server may start an import and update its status (UPDATE also allows
-- SELECT ... FOR UPDATE, which the consumer uses to handle one batch of an
-- import at a time), and record rows. Never DELETE, never TRUNCATE.
GRANT SELECT, INSERT, UPDATE ON imports TO stockroom_app;
GRANT SELECT, INSERT ON import_rows TO stockroom_app;
REVOKE TRUNCATE ON imports, import_rows FROM PUBLIC, CURRENT_USER;
