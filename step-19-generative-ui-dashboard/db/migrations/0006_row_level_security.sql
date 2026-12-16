-- 0006: ROW-LEVEL SECURITY ON EVERY BUSINESS TABLE (book lessons 19.8, 19.9)
--
-- The tools already filter by org_id = $1. Row-level security is the second
-- guard: even if a query forgets that filter, Postgres itself hides other
-- companies' rows.
--
--   ENABLE  turns the policies on.
--   FORCE   makes them apply to the table's owner as well. (On Neon the owner
--           also has BYPASSRLS, which skips policies anyway, which is exactly
--           why the Worker never connects as the owner.)
--   USING       which existing rows a query may see, update or delete.
--   WITH CHECK  which rows an INSERT or UPDATE may write.
--
-- The company is read from app.tenant_id, which forTenant() sets for ONE
-- transaction with set_config('app.tenant_id', $1, true). The second argument
-- of current_setting, true, means "return NULL if it was never set", and
-- org_id = NULL is never true: with no company set, a query sees NO rows and
-- may write none. It fails closed.
--
-- The policy is for every role (TO PUBLIC), not only stockroom_app, so the
-- seed and migration scripts set the company the same way (see src/seed.ts).

ALTER TABLE customers           ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers           FORCE ROW LEVEL SECURITY;
ALTER TABLE categories          ENABLE ROW LEVEL SECURITY;
ALTER TABLE categories          FORCE ROW LEVEL SECURITY;
ALTER TABLE products            ENABLE ROW LEVEL SECURITY;
ALTER TABLE products            FORCE ROW LEVEL SECURITY;
ALTER TABLE orders              ENABLE ROW LEVEL SECURITY;
ALTER TABLE orders              FORCE ROW LEVEL SECURITY;
ALTER TABLE order_items         ENABLE ROW LEVEL SECURITY;
ALTER TABLE order_items         FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales  ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.flat_sales  FORCE ROW LEVEL SECURITY;
ALTER TABLE staging.sales_1nf   ENABLE ROW LEVEL SECURITY;
ALTER TABLE staging.sales_1nf   FORCE ROW LEVEL SECURITY;

CREATE POLICY tenant_isolation ON customers FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON categories FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON products FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON orders FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON order_items FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON staging.flat_sales FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON staging.sales_1nf FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
