// npm run create-worker-role                      -> on the branch in DATABASE_URL (your dev branch)
// npm run create-worker-role -- PROD_DATABASE_URL -> on the database the step-13 Worker uses
//
// Creates (or resets) the login role stockroom_worker that Hyperdrive connects
// as: a member of stockroom_app (migration 0005), NOBYPASSRLS, with the
// password from WORKER_DB_PASSWORD in the git-ignored .dev.vars.
// Run `npm run migrate` on the same branch first.
// Prints only the host, database and role name, never the password.
import { WORKER_ROLE, describeTarget, ensureLoginRole, readDevVar } from "./migrate-lib.ts";

const key = process.argv[2] ?? "DATABASE_URL";
if (!/^[A-Z0-9_]+$/.test(key)) throw new Error("Pass the NAME of a variable in .dev.vars, not a connection string.");
const ownerUrl = readDevVar(key);
const password = readDevVar("WORKER_DB_PASSWORD");
if (!ownerUrl || !password) {
  console.error(`${key} and WORKER_DB_PASSWORD must both be set in .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}
await ensureLoginRole(ownerUrl, WORKER_ROLE, password);
const url = new URL(ownerUrl);
console.log(`Role ${WORKER_ROLE} is ready on ${describeTarget(ownerUrl)}.`);
console.log("For the Hyperdrive config, use:");
console.log(`  host:     ${url.hostname}   (the direct host, WITHOUT -pooler)`);
console.log(`  port:     ${url.port || "5432"}`);
console.log(`  database: ${url.pathname.slice(1)}`);
console.log(`  user:     ${WORKER_ROLE}`);
console.log("  password: the WORKER_DB_PASSWORD value in .dev.vars (copy it from the file, it is not printed here)");
