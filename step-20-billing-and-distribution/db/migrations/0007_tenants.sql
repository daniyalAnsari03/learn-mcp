-- 0007: THE TENANT DIRECTORY (step 7)
--
-- Which isolation tier each company is on, and for a dedicated company, the
-- name of the Hyperdrive binding that reaches ITS OWN database. No row means
-- "shared": the default for every company.
--
-- Only the owner writes here (`npm run set-tier`). The server can only read
-- it, and only the row of the company set for the transaction (RLS), like
-- every other table. It is created by the same migrations in every tenant
-- database, but the router only ever reads it from the SHARED database.

CREATE TABLE tenants (
  org_id            text PRIMARY KEY CHECK (org_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  tier              text NOT NULL DEFAULT 'shared' CHECK (tier IN ('shared', 'dedicated')),
  database_binding  text CHECK (database_binding ~ '^HYPERDRIVE_TENANT_[A-Z0-9_]{1,40}$'),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  -- A dedicated company must name its database; a shared one must not.
  CHECK ((tier = 'dedicated') = (database_binding IS NOT NULL))
);

ALTER TABLE tenants ENABLE ROW LEVEL SECURITY;
ALTER TABLE tenants FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON tenants FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

GRANT SELECT ON tenants TO stockroom_app;
REVOKE TRUNCATE ON tenants FROM PUBLIC, CURRENT_USER;
