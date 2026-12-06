# Step 06 – Neon in production

**Live /mcp URL:** https://learn-mcp-step-06.daniyal-fde.workers.dev/mcp

Done when: a tool call reaches Neon only through Hyperdrive as stockroom_worker, and company A can never read or write company B's rows.

## What I built
- Worker reaches Neon only through Hyperdrive (config learn-mcp-step-06-db, caching OFF). No connection string in the Worker.
- Two roles: neondb_owner (migrations, seed, has BYPASSRLS) and stockroom_worker (Hyperdrive login, NO BYPASSRLS, only SELECT + INSERT on orders/order_items).
- RLS forced on 7 business tables, one policy: org_id = current_setting('app.tenant_id', true). No company set = no rows.
- forTenant(): BEGIN, set_config(company, local), run query, COMMIT. Company comes from the verified token, never from tool input.
- New tools: list_orders (paging with cursor), get_sales_summary, create_order (header + lines in one transaction, price from catalog).

## Which check catches which bug
| Planted bug | Data matrix (as company A) | Query check (as owner) |
| --- | --- | --- |
| WITH CHECK (true) | catches: A can write B's row | – |
| Query outside forTenant | catches: A's own data disappears | – |
| No org_id in WHERE | can't catch (RLS hides B) | catches: B's rows appear |

All three are automatic tests in test/rls.test.ts.

## Tested
- npm test: 97/97 pass, typecheck pass.
- Claude (Daniyal's company): list_orders, get_sales_summary, create_order → SO-W8C6475DA6 (claude.png, claude2.png). Claude asked me to confirm before creating the order; I kept that.
- ChatGPT, second account (Hira's company): first 0 orders (chatgpt-isolation.png), after seeding 123, not 124. My Claude order never showed there (chatgpt2.png). create_order in ChatGPT → SO-WD2C37C4E8, saved under Hira's company only (chatgpt.png).
- Neon: Worker connections show as stockroom_worker, not neondb_owner.

## Changes from the README / my decisions
- Role split into a NOLOGIN group (migration) + a LOGIN role (script), so no password is committed.
- Planted bugs kept as permanent tests instead of added and deleted by hand.
- Nothing refused in this step.

## Reflection
- Learned: the owner role bypasses RLS, so the Worker needs its own role.
- Hard: Hyperdrive setup and getting the right connection string (pooling off); solved by copying from Neon Connect step by step.
- Next: read Postgres docs on roles and BYPASSRLS.
