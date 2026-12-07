// npm run embed -- <orgId> a|b [KEY]
// Loads the sample policies of company A or B into ONE company, one passage
// per numbered rule, and embeds that company's product descriptions. Runs on
// your machine as the owner; every write sets the company for its transaction,
// exactly like the Worker. KEY is the NAME of a connection string in
// .dev.vars: PROD_DATABASE_URL (default) or ENTERPRISE_DATABASE_URL for the
// dedicated company.
import pg from "pg";
import { toVector } from "../src/embedding.ts";
import { productText } from "../src/passages.ts";
import { prepareDocument, storeDocument, type PreparedDocument } from "../src/search.ts";
import { assertSafeId } from "../src/tenant.ts";
import { describeTarget, readDevVar } from "./migrate-lib.ts";
import { readPolicies } from "./policy-files.ts";
import { restEmbedder } from "./workers-ai.ts";

const [orgArg, company, key = "PROD_DATABASE_URL"] = process.argv.slice(2);
if (!orgArg || (company !== "a" && company !== "b") || !/^[A-Z0-9_]+$/.test(key)) {
  console.error("Usage: npm run embed -- <orgId> a|b [PROD_DATABASE_URL|ENTERPRISE_DATABASE_URL]");
  process.exit(1);
}
const orgId = assertSafeId("orgId", orgArg);
const url = readDevVar(key);
if (!url) {
  console.error(`${key} is not set in .dev.vars.`);
  process.exit(1);
}
const embedder = restEmbedder();
const client = new pg.Client({ connectionString: url });
client.on("error", () => {});
await client.connect();

async function inCompany<T>(work: () => Promise<T>): Promise<T> {
  await client.query("BEGIN");
  try {
    await client.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
    const result = await work();
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

try {
  // Embed first, then write: no transaction waits on the model.
  const documents: PreparedDocument[] = [];
  for (const file of readPolicies(company)) documents.push(await prepareDocument(embedder, file));
  const products = await inCompany(
    async () =>
      (await client.query<{ product_id: number; name: string; description: string }>(
        "SELECT product_id, name, description FROM products WHERE org_id = $1 AND description IS NOT NULL ORDER BY product_id",
        [orgId],
      )).rows,
  );
  const vectors = products.length ? await embedder.embed(products.map((p) => productText(p.name, p.description))) : [];
  await inCompany(async () => {
    for (const doc of documents) {
      const saved = await storeDocument(client, orgId, "embed-script", embedder.model, doc);
      console.log(`  ${saved.document}: ${saved.passages} passages${saved.replaced ? " (replaced)" : ""}`);
    }
    for (const [i, p] of products.entries()) {
      await client.query("UPDATE products SET description_embedding = $3::vector, embedding_model = $4 WHERE org_id = $1 AND product_id = $2", [
        orgId,
        p.product_id,
        toVector(vectors[i]!),
        embedder.model,
      ]);
    }
  });
  console.log(`Loaded company ${company.toUpperCase()} policies and ${products.length} product embeddings into ${orgId} on ${describeTarget(url)}.`);
  if (products.length === 0) console.log("This company has no products yet. Run `npm run seed -- <orgId> " + key + "` first, then run embed again.");
} finally {
  await client.end();
}
