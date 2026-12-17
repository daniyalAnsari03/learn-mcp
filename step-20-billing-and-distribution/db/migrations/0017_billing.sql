-- 0017: BILLING (step 20): each company's plan, its Stripe Checkout sessions,
-- and the Stripe events already applied.
--
-- The three plans themselves (free, pro, team) and their monthly limits are
-- fixed in src/billing.ts; these tables hold only what is PER COMPANY.
--
-- Like the tenants table (0007), the server reads and writes billing rows only
-- in the SHARED database, whatever the company's tier: the plan belongs to the
-- company, not to where its sales rows live. The migration runs in every
-- tenant database anyway, so all databases keep the same schema.
--
-- Forced row-level security on all three, with the same tenant policy as
-- every business table: a company only ever sees its own plan.

-- One row per company that ever chose a paid plan. No row = the free plan.
CREATE TABLE company_plans (
  org_id                  text PRIMARY KEY CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  plan                    text NOT NULL DEFAULT 'free' CHECK (plan IN ('free', 'pro', 'team')),
  stripe_customer_id      text CHECK (stripe_customer_id ~ '^cus_[A-Za-z0-9]{1,250}$'),
  stripe_subscription_id  text CHECK (stripe_subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$'),
  -- Stripe's event.created (seconds) of the last event applied: an OLDER
  -- event arriving late is ignored, so it can never undo a newer change.
  last_event_created      bigint NOT NULL DEFAULT 0,
  -- When the plan last went DOWN (a cancellation or a downgrade). Background
  -- work started before this stops at its next run-time check.
  downgraded_at           timestamptz,
  updated_at              timestamptz NOT NULL DEFAULT now()
);

-- One row per Checkout session the server created. The webhook finds the
-- company from THIS record (by session id, later by subscription id), never
-- from metadata or anything the browser or Stripe event claims.
CREATE TABLE checkout_sessions (
  org_id           text NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  session_id       text PRIMARY KEY CHECK (session_id ~ '^cs_(test|live)_[A-Za-z0-9]{1,250}$'),
  plan             text NOT NULL CHECK (plan IN ('pro', 'team')),
  created_by       text NOT NULL CHECK (length(created_by) <= 128),
  created_at       timestamptz NOT NULL DEFAULT now(),
  -- Filled in when checkout.session.completed arrives, so later subscription
  -- events (updated, deleted) find the company the same way.
  subscription_id  text UNIQUE CHECK (subscription_id ~ '^sub_[A-Za-z0-9]{1,250}$')
);

-- Every Stripe event applied, by id: the same event delivered twice changes
-- the plan once (Stripe delivers at least once).
CREATE TABLE stripe_events (
  org_id       text NOT NULL CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  event_id     text PRIMARY KEY CHECK (event_id ~ '^evt_[A-Za-z0-9]{1,250}$'),
  type         text NOT NULL CHECK (length(type) <= 100),
  created      bigint NOT NULL,
  received_at  timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_plans ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_plans FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON company_plans FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

ALTER TABLE checkout_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE checkout_sessions FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON checkout_sessions FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- THE ONE NARROW LOOKUP. A Stripe webhook arrives with no signed-in user, so
-- no company is set and the policy above hides every row. This second policy
-- lets a transaction that set ONLY app.billing_ref (and NO company) read the
-- one checkout row whose session id or subscription id equals it. It is
-- SELECT only, works only while no company is set (so it can never widen a
-- normal tool's view), and src/db.ts (billingCompanyFor) reads just org_id.
-- Then the webhook sets that company with forTenant, like any tool.
-- (Not a SECURITY DEFINER function: lesson 19.10 counts those as an RLS gap,
-- and test/rls.test.ts refuses any the connector role can run.)
CREATE POLICY billing_lookup ON checkout_sessions FOR SELECT TO PUBLIC
  USING (
    coalesce(current_setting('app.tenant_id', true), '') = ''
    AND coalesce(current_setting('app.billing_ref', true), '') <> ''
    AND (session_id = current_setting('app.billing_ref', true) OR subscription_id = current_setting('app.billing_ref', true))
  );

ALTER TABLE stripe_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE stripe_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON stripe_events FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT, INSERT, UPDATE ON company_plans TO stockroom_app;
GRANT SELECT, INSERT ON checkout_sessions TO stockroom_app;
GRANT UPDATE (subscription_id) ON checkout_sessions TO stockroom_app;
-- Append-only, like the audit log.
GRANT SELECT, INSERT ON stripe_events TO stockroom_app;
REVOKE TRUNCATE ON company_plans, checkout_sessions, stripe_events FROM PUBLIC, CURRENT_USER;
REVOKE DELETE ON checkout_sessions, stripe_events FROM PUBLIC, CURRENT_USER;
