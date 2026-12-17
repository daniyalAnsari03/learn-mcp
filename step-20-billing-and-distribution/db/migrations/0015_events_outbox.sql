-- 0015: THE EVENTS OUTBOX (step 15, the Events extension)
--
-- The transactional outbox pattern: an event is written to this table IN THE
-- SAME TRANSACTION as the change that caused it (create_order, submit_draft,
-- an imported order). So:
--   * a rolled-back order never leaves an event behind;
--   * a committed order always has its event, even if publishing it to the
--     queue fails afterwards: published_at stays NULL and the next drain of
--     the company's outbox picks it up.
--
-- Two event names (see src/events.ts for their payloads):
--   order.created            dedupe_key = the order id
--   sales.threshold_reached  dedupe_key = the month (YYYY-MM): at most ONE per
--                            company per month, enforced by the UNIQUE below,
--                            even when two orders cross the line at once.
--
-- seq orders a company's events and is the poll cursor. event_id is the
-- stable id every delivery carries, so a client can ignore a copy.
-- Forced row-level security like every business table.

CREATE TABLE events_outbox (
  org_id        text NOT NULL,
  seq           bigint GENERATED ALWAYS AS IDENTITY,
  event_id      uuid NOT NULL DEFAULT gen_random_uuid(),
  name          text NOT NULL CHECK (name IN ('order.created', 'sales.threshold_reached')),
  dedupe_key    text NOT NULL CHECK (length(dedupe_key) <= 64),
  -- The small payload (ids and totals, never full personal data).
  data          jsonb NOT NULL CHECK (pg_column_size(data) <= 2000),
  -- The tenant envelope of the request that caused it (who and which request).
  user_id       text CHECK (length(user_id) <= 128),
  request_id    text CHECK (length(request_id) <= 64),
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  -- Set when the queue consumer has handed it to every webhook subscriber.
  published_at  timestamptz,
  PRIMARY KEY (org_id, seq),
  UNIQUE (org_id, event_id),
  UNIQUE (org_id, name, dedupe_key)
);

-- The consumer's "what is left to publish" query.
CREATE INDEX events_outbox_unpublished ON events_outbox (org_id, seq) WHERE published_at IS NULL;

ALTER TABLE events_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE events_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON events_outbox FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server writes events and marks them published. It never deletes one.
GRANT SELECT, INSERT ON events_outbox TO stockroom_app;
GRANT UPDATE (published_at) ON events_outbox TO stockroom_app;
REVOKE TRUNCATE ON events_outbox FROM PUBLIC, CURRENT_USER;
