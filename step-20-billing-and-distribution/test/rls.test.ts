// Row-level security, the least-privilege role, the gaps RLS does not cover
// (book lesson 19.10), and the data matrix with its planted bugs (19.12).
import { beforeAll, describe, expect, it, vi } from "vitest";
import { forTenant, type Queryable } from "../src/db";
import { LIST_ORDERS_SQL, listOrders } from "../src/orders";
import { guard } from "../src/server";
import { callTool, newUserWithSales, rpcRaw, testEnv, tokenFor, withAppDb, withDb, type TestUser } from "./helpers";
import { A_MARKER, A_ONLY_ID, B_MARKER, B_ONLY_ID, BUSINESS_TABLES, ownerBypassRunner, plantMarkers, reportIdOf, tableMatrix, toolMatrix, type Runner } from "./matrix";

/** The real path every tool uses. */
const realRunner: Runner = (orgId, fn) => forTenant({ orgId, tier: "shared", databaseBinding: null }, fn, { readOnly: false });

let a: TestUser;
let b: TestUser;

beforeAll(async () => {
  a = await newUserWithSales("company-a");
  b = await newUserWithSales("company-b");
  await plantMarkers(a.orgId, A_MARKER, A_ONLY_ID);
  await plantMarkers(b.orgId, B_MARKER, B_ONLY_ID);
});

describe("the connector role (what Hyperdrive logs in as)", () => {
  it("has no BYPASSRLS, is not the owner, and is not in neon_superuser", async () => {
    // Read through forTenant: exactly the connection the tools use.
    const me = await forTenant({ orgId: a.orgId, tier: "shared", databaseBinding: null }, async (db) => (await db.query(
      `SELECT current_user AS name, r.rolbypassrls, r.rolsuper, r.rolcreaterole, r.rolcreatedb,
              pg_has_role(current_user, 'neon_superuser', 'MEMBER') AS in_neon_superuser,
              pg_has_role(current_user, 'stockroom_app', 'USAGE') AS uses_stockroom_app,
              (SELECT tableowner FROM pg_tables WHERE tablename = 'orders') AS orders_owner
       FROM pg_roles AS r WHERE r.rolname = current_user`,
    )).rows[0]);
    expect(me.rolbypassrls).toBe(false);
    expect(me.rolsuper).toBe(false);
    expect(me.rolcreaterole).toBe(false);
    expect(me.rolcreatedb).toBe(false);
    expect(me.in_neon_superuser).toBe(false);
    expect(me.uses_stockroom_app).toBe(true);
    expect(me.name).not.toBe(me.orders_owner);
  });

  it("the group role stockroom_app from migration 0005 has no BYPASSRLS and cannot log in", async () => {
    const row = await withDb(async (db) => (await db.query("SELECT rolbypassrls, rolcanlogin FROM pg_roles WHERE rolname = 'stockroom_app'")).rows[0]);
    expect(row).toEqual({ rolbypassrls: false, rolcanlogin: false });
  });

  it("cannot change the schema: no CREATE TABLE, ALTER, DROP or new policy", async () => {
    for (const ddl of [
      "CREATE TABLE public.sneaky (x int)",
      "CREATE TABLE staging.sneaky (x int)",
      "ALTER TABLE orders DISABLE ROW LEVEL SECURITY",
      "DROP POLICY tenant_isolation ON orders",
      "ALTER TABLE orders ADD COLUMN x int",
    ]) {
      const error = await withAppDb((db) => db.query(ddl).then(() => null, (e: { code?: string }) => e.code));
      expect(error, ddl).toMatch(/^42/); // 42501 permission denied, or 42P01/42883 when it cannot even see it
    }
  });

  it("cannot UPDATE, DELETE or TRUNCATE business rows, and cannot read schema_migrations", async () => {
    for (const sql of ["UPDATE customers SET city = 'X'", "DELETE FROM order_items", "TRUNCATE orders CASCADE", "SELECT * FROM schema_migrations"]) {
      const code = await withAppDb((db) => db.query(sql).then(() => "ran", (e: { code?: string }) => e.code));
      expect(code, sql).toBe("42501");
    }
  });
});

describe("row-level security (migration 0006)", () => {
  it("is ENABLED and FORCED on every business table, with a USING and WITH CHECK policy for all roles", async () => {
    const rows = await withDb(async (db) => (await db.query(
      `SELECT n.nspname || '.' || c.relname AS t, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced,
              p.polroles = '{0}' AS for_all_roles, p.polcmd,
              pg_get_expr(p.polqual, p.polrelid) AS using_expr, pg_get_expr(p.polwithcheck, p.polrelid) AS check_expr
       FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
       LEFT JOIN pg_policy AS p ON p.polrelid = c.oid
       WHERE c.relkind = 'r' AND n.nspname IN ('public', 'staging') AND c.relname <> 'schema_migrations'
         AND (p.polname IS NULL OR p.polname <> 'billing_lookup')`,
    )).rows);
    const tables = BUSINESS_TABLES.map((t) => (t.includes(".") ? t : `public.${t}`));
    // No business table may be missing from this list (a new table needs RLS too).
    expect(rows.map((r) => r.t).sort()).toEqual([...tables].sort());
    for (const r of rows) {
      expect(r, r.t).toMatchObject({ enabled: true, forced: true, for_all_roles: true, polcmd: "*" });
      expect(r.using_expr, r.t).toBe("(org_id = current_setting('app.tenant_id'::text, true))");
      expect(r.check_expr, r.t).toBe(r.using_expr);
    }
  });

  it("step 20: the ONLY other policy is billing_lookup, SELECT only, on checkout_sessions, and only while no company is set", async () => {
    const extra = await withDb(async (db) => (await db.query(
      `SELECT c.relname AS t, p.polname, p.polcmd, pg_get_expr(p.polqual, p.polrelid) AS using_expr
         FROM pg_policy AS p JOIN pg_class AS c ON c.oid = p.polrelid JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname IN ('public', 'staging') AND p.polname <> 'tenant_isolation'`,
    )).rows);
    expect(extra.map((r) => [r.t, r.polname, r.polcmd])).toEqual([["checkout_sessions", "billing_lookup", "r"]]);
    expect(extra[0].using_expr).toContain("current_setting('app.tenant_id'::text, true)");
    expect(extra[0].using_expr).toContain("current_setting('app.billing_ref'::text, true)");
    // With A's company set, the billing ref widens nothing: A still sees only its own sessions.
    const seen = await withAppDb(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.billing_ref', $2, true)", [a.orgId, "cs_test_mk" + B_ONLY_ID]);
      const rows = (await db.query("SELECT DISTINCT org_id FROM checkout_sessions")).rows.map((r) => r.org_id);
      await db.query("ROLLBACK");
      return rows;
    });
    expect(seen).toEqual([a.orgId]);
  });

  it("fails closed: with no company set, the connector role sees no rows in any table", async () => {
    for (const t of BUSINESS_TABLES) {
      const n = await withAppDb(async (db) => Number((await db.query(`SELECT count(*) AS n FROM ${t}`)).rows[0].n));
      expect(n, t).toBe(0);
    }
  });

  it("the company is transaction-local: after COMMIT the same connection sees nothing again (no leak through the pool)", async () => {
    const after = await withAppDb(async (db) => {
      await db.query("BEGIN");
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [a.orgId]);
      const inside = Number((await db.query("SELECT count(*) AS n FROM orders")).rows[0].n);
      await db.query("COMMIT");
      const outside = Number((await db.query("SELECT count(*) AS n FROM orders")).rows[0].n);
      return { inside, outside };
    });
    expect(after.inside).toBeGreaterThan(0);
    expect(after.outside).toBe(0);
  });
});

describe("gaps row-level security does not cover (lesson 19.10)", () => {
  it("the connector role can reach no SECURITY DEFINER function, no non-invoker view and no materialized view", async () => {
    const found = await withDb(async (db) => (await db.query(
      `SELECT 'function ' || n.nspname || '.' || p.proname AS thing
         FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
        WHERE p.prosecdef AND n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND has_function_privilege($1, p.oid, 'EXECUTE')
       UNION ALL
       SELECT 'view ' || n.nspname || '.' || c.relname
         FROM pg_class AS c JOIN pg_namespace AS n ON n.oid = c.relnamespace
        WHERE n.nspname NOT IN ('pg_catalog', 'information_schema')
          AND (c.relkind = 'm' OR (c.relkind = 'v' AND NOT coalesce('security_invoker=true' = ANY(c.reloptions), false)))
          AND has_table_privilege($1, c.oid, 'SELECT')`,
      [testEnv.TEST_APP_ROLE],
    )).rows.map((r) => r.thing));
    expect(found).toEqual([]);
  });

  it("neither the connector role nor the owner holds TRUNCATE on a business table (TRUNCATE skips RLS)", async () => {
    const rows = await withDb(async (db) => (await db.query(
      `SELECT t, has_table_privilege($1, t, 'TRUNCATE') AS app, has_table_privilege(current_user, t, 'TRUNCATE') AS owner
       FROM unnest($2::text[]) AS t`,
      [testEnv.TEST_APP_ROLE, [...BUSINESS_TABLES]],
    )).rows);
    for (const r of rows) expect(r, r.t).toMatchObject({ app: false, owner: false });
  });

  it("'not found' is identical for a missing customer and for another company's customer", async () => {
    const missing = (await callTool(a, "create_order", { customer_id: 999_999, items: [{ product_id: 1, quantity: 1 }] })).result!;
    const others = (await callTool(a, "create_order", { customer_id: B_ONLY_ID, items: [{ product_id: 1, quantity: 1 }] })).result!;
    expect(missing.isError).toBe(true);
    expect(others.isError).toBe(true);
    const text = (r: typeof missing) => r.content![0]!.text.replace(/\d+/g, "N");
    expect(text(others)).toBe(text(missing));
    // The same for products.
    const missingP = (await callTool(a, "create_order", { customer_id: 1, items: [{ product_id: 999_999, quantity: 1 }] })).result!;
    const othersP = (await callTool(a, "create_order", { customer_id: 1, items: [{ product_id: B_ONLY_ID, quantity: 1 }] })).result!;
    expect(text(othersP)).toBe(text(missingP));
  });

  it("logs and errors carry no rows: only the company prefix, the tool and the error code", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const fake = Object.assign(new Error('duplicate key value violates unique constraint "customers_org_id_email_key"'), {
        code: "23505",
        detail: "Key (org_id, email)=(org-x, secret.customer@example.com) already exists.",
      });
      const result = (await guard("org-x", "create_order", async () => {
        throw fake;
      })) as { isError: boolean; content: { text: string }[] };
      expect(result.isError).toBe(true);
      expect(result.content[0]!.text).not.toMatch(/secret|duplicate|customers/);
      const logged = JSON.stringify(spy.mock.calls);
      expect(logged).toContain("org:org-x:");
      expect(logged).toContain("23505");
      expect(logged).not.toMatch(/secret|duplicate|Key \(/);
    } finally {
      spy.mockRestore();
    }
  });
});

describe("the data matrix (lesson 19.12)", () => {
  it("tables: acting as A, nothing of B's can be read, written, moved or deleted, and A sees its own rows", async () => {
    const problems = await withAppDb((db) => tableMatrix(db, a.orgId, b.orgId));
    expect(problems).toEqual([]);
  }, 300_000); // step 20: 20 tables x 6 rolled-back checks, each a round trip to Neon

  it("tools (data functions through forTenant): no answer for A contains B's data, and A's own data shows up", async () => {
    expect(await toolMatrix(realRunner, a.orgId)).toEqual([]);
  }, 300_000); // ~25 calls, each a new connection to Neon

  it("tools (end to end through /mcp): every tool called as A returns nothing of B's", async () => {
    // Step 20: test tokens live 10 minutes and this file runs longer than that on a slow line, so mint fresh ones.
    a = { ...a, token: await tokenFor(a.id, a.orgId) };
    b = { ...b, token: await tokenFor(b.id, b.orgId) };
    const tools = (await rpcRaw("tools/list", {}, a.token)).body.result!.tools as { name: string }[];
    const args: Record<string, Record<string, unknown>[]> = {
      describe_schema: [{}],
      answer_business_question: [{ question: "best_customers", limit: 20 }, { question: "quiet_customers", limit: 20 }],
      compare_designs: [{ question: "customer_cities" }, { question: "product_prices" }],
      list_orders: [{ page_size: 50 }, { customer: "Secret" }, { product: "Zeta" }],
      get_sales_summary: [{ group_by: "customer", limit: 50 }, { group_by: "product", limit: 50 }],
      create_order: [{ customer_id: B_ONLY_ID, items: [{ product_id: B_ONLY_ID, quantity: 1 }] }],
      list_company_members: [{}],
      get_order: [{ order_id: `MK-${B_ONLY_ID}` }],
      list_my_companies: [{}],
      search_sales_policy: [{ question: "special saffron discount rule" }],
      find_products: [{ description: "special saffron threads", limit: 10 }],
      add_policy_document: [{ document_id: "marker", title: "Mine", text: "1. A's own rule." }],
      get_company_settings: [{}],
      // Step 10: the playbook (also served as the company-playbook skill).
      get_company_playbook: [{}],
      update_company_playbook: [{ sign_off_steps: ["A's own sign-off"] }],
      // Step 9: the order form lists A's customers and products only.
      show_order_form: [{}],
      // A is admin of A: these act on A only, whatever B's details are.
      update_company_settings: [{ sales_threshold: 123 }],
      invite_member: [{ email: `invitee-${Date.now()}@example.com` }],
      remove_member: [{ email: "nobody@example.com" }],
      // Step 11: a draft with B's customer and product ids shows them as "not found", and cannot be submitted.
      add_to_draft: [{ customer_id: B_ONLY_ID, items: [{ product_id: B_ONLY_ID, quantity: 1 }] }],
      view_draft: [{}],
      submit_draft: [{}],
      clear_draft: [{}],
      // Step 12: an import with B's customer and product ids, then A's status and B's import id guessed.
      bulk_import_orders: [{ csv: `order_date,customer_id,product_id,quantity\n2026-11-01,${B_ONLY_ID},${B_ONLY_ID},1` }],
      get_import_status: [{}, { import_id: `IMP-${String(B_ONLY_ID).padStart(12, "0")}` }],
      // Step 13: A's own report, then B's report id guessed (status and approval).
      start_sales_report: [{ year: 2026 }],
      // Step 14: the task-based report (called here without the Tasks extension: the plain fallback).
      generate_sales_report: [{ year: 2026 }],
      get_report_status: [{}, { report_id: reportIdOf(B_ONLY_ID) }],
      approve_report: [{ report_id: reportIdOf(B_ONLY_ID) }],
      // Step 15: A's own events only, whichever event is asked for.
      list_recent_events: [{}, { name: "order.created", limit: 50 }, { name: "sales.threshold_reached" }],
      // Step 16: A's own audit log only.
      list_audit_log: [{}, { tool: "remove_member", limit: 50 }],
      // Step 20: A's own plan and usage only; an upgrade is for A only (no Stripe key in tests: refused).
      get_my_plan: [{}],
      upgrade_plan: [{ plan: "team" }],
      // Step 19: all seven panels over three calls (at most four each), every group_by.
      // 28-30 Nov holds both companies' marker orders, so B's would show if it leaked.
      show_sales_dashboard: [
        { from: "2026-11-28", to: "2026-11-30", panels: ["kpi", "chart", "table", "form"], group_by: "customer" },
        { from: "2026-11-28", to: "2026-11-30", panels: ["chart", "draft", "import", "report"], group_by: "product" },
        { from: "2026-07-01", to: "2026-09-30", panels: ["report", "kpi", "chart"], group_by: "month" },
      ],
    };
    expect(tools.map((t) => t.name).sort()).toEqual(Object.keys(args).sort()); // a new tool must be added to the matrix
    for (const t of tools) {
      for (const input of args[t.name]!) {
        const reply = await callTool(a, t.name, input);
        expect(JSON.stringify(reply), `${t.name} ${JSON.stringify(input)}`).not.toContain(B_MARKER);
        expect(JSON.stringify(reply)).not.toContain(b.id);
        // A read-only dashboard call must really run, not return an error that trivially leaks nothing.
        if (t.name === "show_sales_dashboard") expect(reply.result?.isError, JSON.stringify(reply).slice(0, 300)).toBeFalsy();
      }
    }
    // Step 19 positive control: the dashboard really read A's data (a call that
    // saw nothing would also "leak nothing").
    const dash = await callTool(a, "show_sales_dashboard", args.show_sales_dashboard![0]!);
    expect(dash.result?.isError, JSON.stringify(dash).slice(0, 300)).toBeFalsy();
    const content = dash.result!.structuredContent as { panels: string[]; chart?: unknown; table?: unknown; form?: unknown; totals?: { orders: number } };
    expect(content.panels).toEqual(["kpi", "chart", "table", "form"]);
    expect(content.totals!.orders).toBeGreaterThan(0);
    for (const part of [content.chart, content.table, content.form]) expect(JSON.stringify(part)).toContain(A_MARKER);
  }, 300_000);
});

describe("planted bugs: the matrix must catch the first two; only the query check catches the third", () => {
  it("planted bug 1, a policy WITH CHECK (true): the table matrix catches the write into company B", async () => {
    await withDb((db) => db.query("ALTER POLICY tenant_isolation ON orders WITH CHECK (true)"));
    try {
      const problems = await withAppDb((db) => tableMatrix(db, a.orgId, b.orgId));
      expect(problems).toContain("LEAK orders: acting as A, a row for company B was WRITTEN");
    } finally {
      await withDb((db) => db.query("ALTER POLICY tenant_isolation ON orders WITH CHECK (org_id = current_setting('app.tenant_id', true))"));
    }
    // Removed again: the matrix is clean.
    expect(await withAppDb((db) => tableMatrix(db, a.orgId, b.orgId))).toEqual([]);
    // The matrix runs twice over every table (12 since step 10) on a remote Neon
    // database, so it needs more than the default 90 seconds on a slow line.
  }, 300_000);

  it("(a policy with NO WITH CHECK would not leak: Postgres then checks new rows with USING)", async () => {
    await withDb(async (db) => {
      await db.query("DROP POLICY tenant_isolation ON orders");
      await db.query("CREATE POLICY tenant_isolation ON orders FOR ALL TO PUBLIC USING (org_id = current_setting('app.tenant_id', true))");
    });
    try {
      expect(await withAppDb((db) => tableMatrix(db, a.orgId, b.orgId))).toEqual([]);
    } finally {
      await withDb(async (db) => {
        await db.query("DROP POLICY tenant_isolation ON orders");
        await db.query(
          "CREATE POLICY tenant_isolation ON orders FOR ALL TO PUBLIC USING (org_id = current_setting('app.tenant_id', true)) WITH CHECK (org_id = current_setting('app.tenant_id', true))",
        );
      });
    }
  });

  it("planted bug 2, a query outside forTenant: the tool matrix catches it (A's own data is gone)", async () => {
    // The bug: the tool's queries run on a connection, but not inside
    // forTenant, so no company is set for them.
    const outsideForTenant: Runner = (_orgId, fn) => withAppDb((db) => fn(db));
    const problems = await toolMatrix(outsideForTenant, a.orgId);
    expect(problems).toContain("list_orders: A's answer is missing A's OWN data (positive control failed)");
    // On a pooled connection where an earlier request left a SESSION-level
    // setting for company B, RLS would show B's rows, and only the query's own
    // org_id = A filter stops them, so A again sees nothing of its own: the
    // positive control catches this variant too.
    const pooledAfterB: Runner = (_orgId, fn) =>
      withAppDb(async (db) => {
        await db.query("SELECT set_config('app.tenant_id', $1, false)", [b.orgId]); // the earlier request's mistake
        return fn(db);
      });
    expect(await toolMatrix(pooledAfterB, a.orgId)).toContain("list_orders: A's answer is missing A's OWN data (positive control failed)");
  }, 300_000);

  it("planted bug 3, a tool query with no org_id in its WHERE: the matrix CANNOT catch it, the query check can", async () => {
    // The bug: list_orders without its own company filter.
    const buggySql = LIST_ORDERS_SQL.replace("o.org_id = $1", "true");
    expect(buggySql).not.toBe(LIST_ORDERS_SQL);
    // Note: ORDER_FILTER is shared, so the real count query keeps its filter; the page query does not.
    const buggyList = (db: Queryable, orgId: string) => listOrders(db, orgId, { page_size: 50, customer: "Secret" }, buggySql);

    // 1. The matrix's way (forTenant, connector role): RLS still hides B's rows, so nothing to see.
    const viaRls = await realRunner(a.orgId, (db) => buggyList(db, a.orgId));
    expect(JSON.stringify(viaRls)).not.toContain(B_MARKER);

    // 2. The query check: run the query as a role that BYPASSES RLS (the owner,
    //    on this test database). Now only the query's own filter protects B.
    const viaBypass = await ownerBypassRunner(a.orgId, (db) => buggyList(db, a.orgId));
    expect(JSON.stringify(viaBypass)).toContain(B_MARKER); // caught

    // And every REAL tool query passes the same check: nothing of B's with RLS bypassed.
    const problems = (await toolMatrix(ownerBypassRunner, a.orgId)).filter((p) => p.startsWith("LEAK"));
    expect(problems).toEqual([]);
  }, 300_000);

  it("the owner on this test database really does bypass RLS (so the query check above means something)", async () => {
    const bypass = await withDb(async (db) => (await db.query("SELECT rolbypassrls FROM pg_roles WHERE rolname = current_user")).rows[0].rolbypassrls);
    expect(bypass).toBe(true);
  });
});
