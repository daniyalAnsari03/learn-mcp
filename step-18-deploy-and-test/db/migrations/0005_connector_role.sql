-- 0005: A LEAST-PRIVILEGE ROLE FOR THE SERVER
--
-- Two roles, two jobs:
--   * the OWNER role (neondb_owner, the one that created the tables) runs
--     migrations and seeds. On Neon it is in neon_superuser and has BYPASSRLS,
--     so the Worker must NEVER connect as it.
--   * stockroom_app, created here, holds exactly what the server needs: read
--     the business tables and add orders. It cannot change the schema, cannot
--     TRUNCATE, and has NOBYPASSRLS, so row-level security (0006) applies to it.
--
-- Why in SQL and not in the Neon Console: a role made in the Console or the
-- API joins neon_superuser and gets BYPASSRLS, which skips every policy.
-- A role created with CREATE ROLE by the owner does not.
--
-- stockroom_app is NOLOGIN: it is a group that carries the grants. The Worker
-- logs in as stockroom_worker, a member of it, created by
-- `npm run create-worker-role` with a password from the git-ignored .dev.vars,
-- because a password must never be written in a committed migration.
-- Role attributes such as BYPASSRLS are NOT inherited through membership,
-- so the login role is NOBYPASSRLS on its own too (the script sets it).
--
-- Roles belong to the whole Neon branch, not to one database, so this is
-- written to be safe to run again (for example in each test database).

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stockroom_app') THEN
    CREATE ROLE stockroom_app NOLOGIN NOCREATEDB NOCREATEROLE NOBYPASSRLS;
  END IF;
  -- If it already existed (made by someone else, or in the Console), refuse
  -- to go on unless it is really a no-bypass, no-login, no-admin role.
  IF EXISTS (
    SELECT 1 FROM pg_roles
    WHERE rolname = 'stockroom_app' AND (rolbypassrls OR rolsuper OR rolcanlogin OR rolcreaterole OR rolcreatedb)
  ) OR pg_has_role('stockroom_app', 'neon_superuser', 'MEMBER') THEN
    RAISE EXCEPTION 'stockroom_app exists but has BYPASSRLS, LOGIN or admin rights. Drop it and run the migration again.';
  END IF;
END
$$;

-- Nobody but the owner may create objects in our schemas.
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
REVOKE ALL ON SCHEMA staging FROM PUBLIC;
GRANT USAGE ON SCHEMA public, staging TO stockroom_app;

-- Reads: every business table (the tools read these).
GRANT SELECT ON customers, categories, products, orders, order_items TO stockroom_app;
GRANT SELECT ON staging.flat_sales, staging.sales_1nf TO stockroom_app;
-- Writes: only what create_order does. No UPDATE, no DELETE, no TRUNCATE.
GRANT INSERT ON orders, order_items TO stockroom_app;
-- schema_migrations is not a business table: the server gets nothing on it.

-- TRUNCATE ignores row-level security, so no role may use it on these tables,
-- not even the owner (an owner's own privileges can be revoked like any other).
-- A future migration that truly needs it must GRANT it back on purpose.
REVOKE TRUNCATE ON customers, categories, products, orders, order_items, staging.flat_sales, staging.sales_1nf FROM PUBLIC, CURRENT_USER;
