// Reads the sample policies in policies/company-a and policies/company-b.
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { titleOf } from "../src/passages.ts";

export type PolicyFile = { document_id: string; title: string; text: string };

export function readPolicies(company: "a" | "b"): PolicyFile[] {
  const dir = path.join(import.meta.dirname, "..", "policies", `company-${company}`);
  return readdirSync(dir)
    .filter((f) => f.endsWith(".md"))
    .sort()
    .map((f) => {
      const text = readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n");
      const document_id = f.slice(0, -3);
      return { document_id, title: titleOf(text, document_id), text };
    });
}
