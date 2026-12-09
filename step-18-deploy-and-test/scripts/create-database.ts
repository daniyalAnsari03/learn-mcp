// npm run create-database -- enterprise
// Creates one empty database next to the one in PROD_DATABASE_URL (same Neon
// branch), run as the owner: step 12 uses it for the dedicated tier's own
// database "enterprise" on branch step-18. The name is checked strictly, so it
// is safe in CREATE DATABASE. Never drops anything.
import pg from "pg";
import { describeTarget, readDevVar } from "./migrate-lib.ts";

const name = process.argv[2] ?? "";
if (!/^(step14[a-z_]{0,20}|enterprise)$/.test(name)) {
  console.error("Usage: npm run create-database -- step14<suffix> | enterprise");
  process.exit(1);
}
const url = readDevVar("PROD_DATABASE_URL");
if (!url) throw new Error("PROD_DATABASE_URL is not set in .dev.vars");
const client = new pg.Client({ connectionString: url });
client.on("error", () => {});
await client.connect();
try {
  const exists = (await client.query("SELECT 1 FROM pg_database WHERE datname = $1", [name])).rows.length > 0;
  if (exists) console.log(`${name} already exists on ${describeTarget(url)}: nothing to do.`);
  else {
    await client.query(`CREATE DATABASE ${name}`);
    console.log(`Created database ${name} next to ${describeTarget(url)}.`);
  }
} finally {
  await client.end();
}
