// npm run migrate              -> applies db/migrations to DATABASE_URL (your dev branch)
// npm run migrate -- PROD_DATABASE_URL -> applies them to the branch in PROD_DATABASE_URL
// Both values are read from the git-ignored .dev.vars file.
import { describeTarget, migrate, readDevVar } from "./migrate-lib.ts";

const key = process.argv[2] ?? "DATABASE_URL";
if (!/^[A-Z0-9_]+$/.test(key)) throw new Error("Pass the NAME of a variable in .dev.vars, not a connection string.");
const url = readDevVar(key);
if (!url) {
  console.error(`${key} is not set. Put it in .dev.vars (see .dev.vars.example).`);
  process.exit(1);
}
console.log(`Migrating ${describeTarget(url)} (${key})`);
const applied = await migrate(url, undefined, (line) => console.log(line));
console.log(applied.length ? `Done: ${applied.length} migration(s) applied.` : "Nothing to do: every migration has already run.");
