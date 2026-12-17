// npm run eval:retrieval           -> the real model (bge-m3 over Workers AI)
// npm run eval:retrieval -- --test -> the test embedder (CI: no network)
//
// Runs the fixed question set in evals/retrieval.json against the sample
// policies and reports "found in the top three" and "correct abstentions".
// It fails (exit 1) if either falls below evals/baseline.json.
// The ranking is the same as the server's: cosine similarity, top three,
// nothing below the threshold. It ranks in memory, so CI needs no database;
// test/search.test.ts runs the same questions through the tool on Postgres.
import { readFileSync } from "node:fs";
import path from "node:path";
import { cosineSimilarity, testEmbedder, type Embedder } from "../src/embedding.ts";
import { passageText, productText, splitRules } from "../src/passages.ts";
import { readPolicies } from "./policy-files.ts";

type Question = { company: "a" | "b"; question: string; expect: { document: string; line: number } | "abstain" };

const root = path.join(import.meta.dirname, "..");
const read = <T>(file: string) => JSON.parse(readFileSync(path.join(root, file), "utf8")) as T;
const useTest = process.argv.includes("--test");
const embedder: Embedder = useTest ? testEmbedder : (await import("./workers-ai.ts")).restEmbedder();
const threshold = Number(process.argv.find((a) => a.startsWith("--threshold="))?.slice(12) ?? embedder.policyThreshold);

const passages: Record<string, { document: string; line: number; vector: number[] }[]> = {};
for (const company of ["a", "b"] as const) {
  const list = readPolicies(company).flatMap((f) => splitRules(f.text).map((p) => ({ document: f.document_id, title: f.title, ...p })));
  const vectors = await embedder.embed(list.map((p) => passageText(p.title, p.content)));
  passages[company] = list.map((p, i) => ({ document: p.document, line: p.line, vector: vectors[i]! }));
}

const questions = read<Question[]>("evals/retrieval.json");
const asked = await embedder.embed(questions.map((q) => q.question));
let found = 0;
let abstained = 0;
console.log(`Model: ${embedder.model}, threshold ${threshold}`);
questions.forEach((q, i) => {
  const ranked = passages[q.company]!.map((p) => ({ ...p, similarity: cosineSimilarity(asked[i]!, p.vector) })).sort((x, y) => y.similarity - x.similarity);
  const returned = ranked.slice(0, 3).filter((p) => p.similarity >= threshold);
  const expected = q.expect;
  const ok = expected === "abstain" ? returned.length === 0 : returned.some((p) => p.document === expected.document && p.line === expected.line);
  if (ok) expected === "abstain" ? abstained++ : found++;
  const place = expected === "abstain" ? -1 : ranked.findIndex((p) => p.document === expected.document && p.line === expected.line);
  const detail = expected === "abstain" ? `best ${ranked[0]!.similarity.toFixed(3)}` : `expected at rank ${place + 1}, ${ranked[place]!.similarity.toFixed(3)}`;
  console.log(`${ok ? "ok  " : "FAIL"} [${q.company}] ${q.question} (${detail})`);
});
const answerable = questions.filter((q) => q.expect !== "abstain").length;
console.log(`Found in the top three: ${found}/${answerable}. Correct abstentions: ${abstained}/${questions.length - answerable}.`);

// Product codes: search by words beside search by meaning (lesson 19.14).
const sql = readFileSync(path.join(root, "db/migrations/0009_policy_search.sql"), "utf8");
const products = [...sql.matchAll(/\('([^']+)',\s+'([^']*Item code [^']+)'\)/g)].map((m) => ({ name: m[1]!, description: m[2]! }));
const productVectors = await embedder.embed(products.map((p) => productText(p.name, p.description)));
const codes = read<{ question: string; expect: string }[]>("evals/product-codes.json");
const codeVectors = await embedder.embed(codes.map((c) => c.question));
let byMeaning = 0;
let byWords = 0;
codes.forEach((c, i) => {
  const ranked = products.map((p, j) => ({ ...p, similarity: cosineSimilarity(codeVectors[i]!, productVectors[j]!) })).sort((x, y) => y.similarity - x.similarity);
  const rank = ranked.findIndex((p) => p.name === c.expect) + 1;
  const code = /\b[A-Z]{2}-[A-Z]+-\d+\b/.exec(c.question)?.[0];
  const words = code ? products.filter((p) => p.description.includes(code)) : [];
  if (rank === 1) byMeaning++;
  if (words.length === 1 && words[0]!.name === c.expect) byWords++;
  console.log(`code "${c.question}": meaning rank ${rank} (similarity ${ranked[rank - 1]!.similarity.toFixed(3)}), words ${words.map((w) => w.name).join(", ") || "none"}`);
});
console.log(`Product codes ranked first: by meaning ${byMeaning}/${codes.length}, by words ${byWords}/${codes.length}.`);

const baseline = read<Record<string, { found: number; abstained: number }>>("evals/baseline.json")[embedder.model];
if (!baseline) throw new Error(`No baseline for ${embedder.model} in evals/baseline.json`);
if (found < baseline.found || abstained < baseline.abstained) {
  console.error(`RETRIEVAL GOT WORSE: baseline is found ${baseline.found}, abstentions ${baseline.abstained}.`);
  process.exit(1);
}
console.log(`Not worse than the baseline (found ${baseline.found}, abstentions ${baseline.abstained}).`);
