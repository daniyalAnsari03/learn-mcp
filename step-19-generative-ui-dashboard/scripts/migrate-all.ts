// npm run migrate:all
// Runs the SAME numbered migrations on every tenant database: the shared one
// and each dedicated one. Which databases: the names listed in MIGRATE_ALL in
// .dev.vars (for example MIGRATE_ALL=PROD_DATABASE_URL,ENTERPRISE_DATABASE_URL).
// Each database is migrated in turn; the first failure stops the run, so you
// never end up with some tenants on a newer schema without noticing.
import { describeTarget, migrate, readDevVar } from "./migrate-lib.ts";

const keys = (readDevVar("MIGRATE_ALL") ?? "").split(",").map((k) => k.trim()).filter(Boolean);
if (keys.length === 0) {
  console.error("Set MIGRATE_ALL in .dev.vars, e.g. MIGRATE_ALL=PROD_DATABASE_URL,ENTERPRISE_DATABASE_URL");
  process.exit(1);
}
for (const key of keys) {
  if (!/^[A-Z0-9_]+$/.test(key)) throw new Error(`MIGRATE_ALL lists names of .dev.vars keys, not connection strings: ${key}`);
  const url = readDevVar(key);
  if (!url) throw new Error(`${key} is listed in MIGRATE_ALL but not set in .dev.vars`);
  console.log(`Migrating ${describeTarget(url)} (${key})`);
  const applied = await migrate(url, undefined, (line) => console.log(`  ${line}`));
  console.log(applied.length ? `  ${applied.length} migration(s) applied.` : "  Already up to date.");
}
console.log(`Done: ${keys.length} tenant database(s) on the same schema.`);
