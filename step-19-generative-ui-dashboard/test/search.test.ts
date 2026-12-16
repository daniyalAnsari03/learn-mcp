// Search by meaning (step 8): passages, embeddings, cite or abstain, who may
// add documents, and that one company's search never returns another
// company's passage. Uses the deterministic test embedder (no network) on
// real Postgres with pgvector.
import { env } from "cloudflare:workers";
import { beforeAll, describe, expect, it } from "vitest";
import { forTenant } from "../src/db";
import { BGE_M3, DIMENSIONS, bgeM3Embedder, checkVectors, testEmbedder, testVector, toVector } from "../src/embedding";
import { DocumentError, MAX_DOCUMENT_CHARS, productText, splitRules, titleOf } from "../src/passages";
import { searchPolicy } from "../src/search";
import baseline from "../evals/baseline.json";
import questions from "../evals/retrieval.json";
import aCredit from "../policies/company-a/credit-terms.md?raw";
import aDiscounts from "../policies/company-a/discounts.md?raw";
import aReturns from "../policies/company-a/returns.md?raw";
import bCredit from "../policies/company-b/credit-terms.md?raw";
import bDiscounts from "../policies/company-b/discounts.md?raw";
import bReturns from "../policies/company-b/returns.md?raw";
import { callTool, newDedicatedUserWithSales, newUser, newUserWithSales, ownerWriteAs, tokenFor, withDb, type TestUser } from "./helpers";

const POLICIES = {
  a: { "credit-terms": aCredit, discounts: aDiscounts, returns: aReturns },
  b: { "credit-terms": bCredit, discounts: bDiscounts, returns: bReturns },
};
const QUESTION = "What is the biggest discount a salesperson may give without asking anyone?";

let a: TestUser; // shared tier, company A's policies
let b: TestUser; // shared tier, company B's policies (same database as A)
let c: TestUser; // dedicated tier, its own database

async function load(user: TestUser, company: "a" | "b") {
  for (const [document_id, text] of Object.entries(POLICIES[company])) {
    const r = (await callTool(user, "add_policy_document", { document_id, title: titleOf(text, document_id), text })).result!;
    expect(r.isError, r.content?.[0]?.text).toBeUndefined();
  }
}

/** What `npm run embed` does for products, with the test embedder. */
async function embedProducts(orgId: string, which: "shared" | "dedicated" = "shared") {
  const products = await withDb(
    async (db) => (await db.query("SELECT product_id, name, description FROM products WHERE org_id = $1 AND description IS NOT NULL", [orgId])).rows,
    which,
  );
  await ownerWriteAs(
    orgId,
    products.map((p) => [
      "UPDATE products SET description_embedding = $3::vector, embedding_model = $4 WHERE org_id = $1 AND product_id = $2",
      [orgId, p.product_id, toVector(testVector(productText(p.name, p.description))), testEmbedder.model],
    ]),
    which,
  );
  return products.length;
}

const search = async (user: TestUser, question: string) => (await callTool(user, "search_sales_policy", { question })).result!.structuredContent;

beforeAll(async () => {
  a = await newUserWithSales("search-a");
  b = await newUserWithSales("search-b");
  c = await newDedicatedUserWithSales("search-c");
  await load(a, "a");
  await load(b, "b");
  await embedProducts(a.orgId);
}, 300_000);

describe("passages and embeddings", () => {
  it("splits one passage per numbered rule, keeping the line it starts on", () => {
    expect(splitRules("# T\n\n1. First rule\n   carries on.\n2) Second")).toEqual([
      { line: 3, content: "1. First rule carries on." },
      { line: 5, content: "2) Second" },
    ]);
  });

  it("never drops text silently, and refuses documents that are too large", () => {
    expect(() => splitRules("Some preamble\n1. Rule")).toThrow(DocumentError);
    expect(() => splitRules("# only a heading")).toThrow(/No numbered rules/);
    expect(() => splitRules(`1. ${"x".repeat(MAX_DOCUMENT_CHARS)}`)).toThrow(/too large/);
    expect(() => splitRules(Array.from({ length: 101 }, (_, i) => `${i + 1}. r`).join("\n"))).toThrow(/Too many rules/);
  });

  it("fails loudly unless every vector has 1,024 numbers", async () => {
    expect(DIMENSIONS).toBe(1024);
    expect(() => checkVectors([new Array(768).fill(0.1)], 1)).toThrow(/1024/);
    expect(() => checkVectors([], 1)).toThrow(/0 vectors for 1/);
    await expect(bgeM3Embedder(async () => ({ data: [[1, 2, 3]] })).embed(["hi"])).rejects.toThrow(/1024/);
    await expect(bgeM3Embedder(async () => ({ data: [testVector("hi")] })).embed(["hi"])).resolves.toHaveLength(1);
  });
});

describe("search_sales_policy", () => {
  it("returns the company's rule with document and line", async () => {
    const r = await search(a, QUESTION);
    expect(r.abstained).toBe(false);
    expect(r.passages.length).toBeLessThanOrEqual(3);
    expect(r.passages[0]).toMatchObject({ document: "discounts", line: 3 });
    expect(r.passages[0].content).toContain("10%");
    expect(r.message).toMatch(/cite/);
  });

  it("abstains when nothing is close enough, and returns no passages", async () => {
    const r = await search(a, "Which cricket team won the world cup?");
    expect(r).toMatchObject({ abstained: true, passages: [] });
    expect(r.message).toMatch(/don't cover/);
  });

  it("TENANT ISOLATION: the same question gets each company its own rule, never the other's", async () => {
    const ra = await search(a, QUESTION);
    const rb = await search(b, QUESTION);
    const rc = await search(c, QUESTION); // dedicated company with no documents at all
    expect(ra.passages[0].content).toContain("up to 10%");
    expect(rb.passages[0].content).toContain("up to 5%");
    expect(JSON.stringify(ra)).not.toContain("up to 5%");
    expect(JSON.stringify(rb)).not.toContain("up to 10%");
    expect(rc).toMatchObject({ abstained: true, passages: [] });
  });

  it("TENANT ISOLATION: another company's secret rule is never returned, even for its exact words", async () => {
    const secret = "Zebra Falcon secret rebate of forty percent for Quetta wholesalers.";
    const added = (await callTool(b, "add_policy_document", { document_id: "secret", title: "Secret", text: `1. ${secret}` })).result!;
    expect(added.isError).toBeUndefined();
    expect(JSON.stringify(await search(b, secret))).toContain("Zebra Falcon");
    for (const other of [a, c]) expect(JSON.stringify(await search(other, secret))).not.toContain("rebate of forty");
    // Row-level security alone, with the query's own company filter removed:
    const leaked = await forTenant({ orgId: a.orgId, tier: "shared", databaseBinding: null }, async (db) =>
      (await db.query("SELECT org_id FROM policy_passages WHERE content LIKE '%Zebra Falcon%'")).rows, { readOnly: true });
    expect(leaked).toEqual([]);
  });

  it("only compares vectors made by the same model", async () => {
    const vector = testVector(`Discounts policy: ${QUESTION}`);
    const other = await forTenant({ orgId: a.orgId, tier: "shared", databaseBinding: null }, (db) =>
      searchPolicy(db, a.orgId, vector, { model: BGE_M3, policyThreshold: 0 }), { readOnly: true });
    expect(other).toMatchObject({ abstained: true, passages: [] });
  });

  it("the fixed question set through the real tool on Postgres matches the test-embedder baseline", async () => {
    let found = 0;
    let abstained = 0;
    for (const q of questions as { company: "a" | "b"; question: string; expect: { document: string; line: number } | "abstain" }[]) {
      const r = await search(q.company === "a" ? a : b, q.question);
      const expected = q.expect;
      if (expected === "abstain") abstained += r.abstained ? 1 : 0;
      else found += r.passages.some((p: { document: string; line: number }) => p.document === expected.document && p.line === expected.line) ? 1 : 0;
    }
    expect({ found, abstained }).toEqual(baseline[testEmbedder.model as keyof typeof baseline]);
  }, 200_000);
});

describe("add_policy_document", () => {
  it("replaces the previous version of a document", async () => {
    const add = (text: string) => callTool(a, "add_policy_document", { document_id: "parking", title: "Parking", text });
    expect((await add("1. Visitors park behind the warehouse.\n2. Trucks park at gate nine.")).result!.structuredContent).toMatchObject({ passages: 2, replaced: false });
    expect((await add("1. Visitors park in the basement.")).result!.structuredContent).toMatchObject({ passages: 1, replaced: true });
    const rows = await withDb(async (db) => (await db.query("SELECT content FROM policy_passages WHERE org_id = $1 AND document_id = 'parking'", [a.orgId])).rows);
    expect(rows.map((r) => r.content)).toEqual(["1. Visitors park in the basement."]);
  });

  it("two uploads of the same new document at once: exactly one is added, the other replaces nothing unconfirmed (step 16), and one version remains", async () => {
    // Step 16: replacing needs a person's confirmation, so the second upload never replaces silently.
    const add = (text: string) => callTool(a, "add_policy_document", { document_id: "race", title: "Race", text }, { confirm: false });
    const [r1, r2] = await Promise.all([add("1. Version one."), add("1. Version two.\n2. Extra rule.")]);
    const results = [r1.result!, r2.result!];
    expect(results.filter((r) => r.structuredContent?.replaced === false)).toHaveLength(1);
    // The other one is refused (the document appeared meanwhile), or asked to confirm if it came second.
    const other = results.find((r) => r.structuredContent?.replaced !== false)!;
    expect(other.isError).toBe(true);
    expect(other.content![0]!.text).toMatch(/nothing was replaced|Confirmation needed/);
    const rows = await withDb(async (db) => (await db.query("SELECT content FROM policy_passages WHERE org_id = $1 AND document_id = 'race' ORDER BY line", [a.orgId])).rows);
    expect([["1. Version one."], ["1. Version two.", "2. Extra rule."]]).toContainEqual(rows.map((r) => r.content));
  });

  it("is for admins only", async () => {
    const person = await newUser("policy-member");
    await env.AUTH_DB.prepare("INSERT INTO member (id, organizationId, userId, role, createdAt) VALUES (?1, ?2, ?3, 'member', ?4)")
      .bind(crypto.randomUUID(), a.orgId, person.id, new Date().toISOString())
      .run();
    const member = { ...person, orgId: a.orgId, token: await tokenFor(person.id, a.orgId) };
    const r = (await callTool(member, "add_policy_document", { document_id: "discounts", title: "Hack", text: "1. Everything is free." })).result!;
    expect(r.isError).toBe(true);
    expect(r.content![0]!.text).toContain("403");
    // The member may still search.
    expect((await search(member, QUESTION)).passages[0].content).toContain("up to 10%");
  });

  it("gives clear errors for a document that is too large or not numbered, and changes nothing", async () => {
    for (const text of [`1. ${"x".repeat(MAX_DOCUMENT_CHARS)}`, "Discounts are fine."]) {
      const reply = await callTool(a, "add_policy_document", { document_id: "discounts", title: "Discounts policy", text });
      expect(JSON.stringify(reply)).toMatch(/too large|numbered rule/);
    }
    expect((await search(a, QUESTION)).passages[0]).toMatchObject({ document: "discounts", line: 3 });
  });

  it("writes a dedicated company's documents into ITS database only", async () => {
    await callTool(c, "add_policy_document", { document_id: "returns", title: "Returns", text: "1. Cobalt returns within one day." });
    const count = (which: "shared" | "dedicated") =>
      withDb(async (db) => Number((await db.query("SELECT count(*) AS n FROM policy_passages WHERE org_id = $1", [c.orgId])).rows[0].n), which);
    expect(await count("dedicated")).toBe(1);
    expect(await count("shared")).toBe(0);
  });
});

describe("find_products", () => {
  it("finds a product from its description, and abstains for something unrelated", async () => {
    const r = (await callTool(a, "find_products", { description: "lemon liquid soap for cleaning plates and pots" })).result!.structuredContent;
    expect(r.abstained).toBe(false);
    expect(r.products[0].name).toBe("Dishwash Liquid 500ml");
    const none = (await callTool(a, "find_products", { description: "spacecraft telescope" })).result!.structuredContent;
    expect(none).toMatchObject({ abstained: true, products: [] });
  });

  it("TENANT ISOLATION: a company with no embeddings finds nothing of another company's", async () => {
    const r = (await callTool(b, "find_products", { description: "lemon liquid soap for cleaning plates and pots" })).result!.structuredContent;
    expect(r).toMatchObject({ abstained: true, products: [] });
  });
});

describe("pgvector", () => {
  it("is installed in both tenant databases, new enough for iterative_scan, with HNSW indexes", async () => {
    for (const which of ["shared", "dedicated"] as const) {
      const got = await withDb(async (db) => ({
        version: (await db.query("SELECT extversion FROM pg_extension WHERE extname = 'vector'")).rows[0].extversion as string,
        indexes: (await db.query("SELECT indexname FROM pg_indexes WHERE indexname LIKE '%hnsw' ORDER BY 1")).rows.map((r) => r.indexname),
      }), which);
      expect(Number(got.version.split(".").slice(0, 2).join("."))).toBeGreaterThanOrEqual(0.8);
      expect(got.indexes).toEqual(["policy_passages_embedding_hnsw", "products_description_embedding_hnsw"]);
    }
  });
});
