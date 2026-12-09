-- 0016: THE AUDIT LOG (step 16, security hardening)
--
-- One row per tool call: WHO (company, user, request), WHICH tool, WHEN, and
-- the RESULT (ok, error, refused, confirmation needed, rate limited...).
-- Never the arguments, never secrets or tokens, never personal data such as
-- emails or phone numbers: only ids and fixed words. A retailer's security
-- team can ask "who removed this member, and when?" and get an answer.
--
-- Append-only for the server: stockroom_app may INSERT and SELECT, never
-- UPDATE or DELETE, so a compromised tool cannot rewrite history.
-- Forced row-level security like every business table: a company only ever
-- sees its own rows.

CREATE TABLE audit_log (
  org_id       text NOT NULL,
  seq          bigint GENERATED ALWAYS AS IDENTITY,
  at           timestamptz NOT NULL DEFAULT now(),
  user_id      text NOT NULL CHECK (length(user_id) <= 128),
  request_id   text NOT NULL CHECK (length(request_id) <= 64),
  tool         text NOT NULL CHECK (tool ~ '^[a-z0-9_]{1,64}$'),
  outcome      text NOT NULL CHECK (outcome IN ('ok', 'error', 'refused', 'confirmation_needed', 'rate_limited', 'task_started')),
  duration_ms  integer NOT NULL CHECK (duration_ms >= 0),
  PRIMARY KEY (org_id, seq)
);

CREATE INDEX audit_log_newest ON audit_log (org_id, at DESC);

ALTER TABLE audit_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_log FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON audit_log FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT ON audit_log TO stockroom_app;
REVOKE UPDATE, DELETE, TRUNCATE ON audit_log FROM PUBLIC, CURRENT_USER;
