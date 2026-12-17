// Splitting a policy document into passages: ONE PER NUMBERED RULE, each with
// the line it starts on, so every answer can cite document and line. Plain
// TypeScript, used by add_policy_document, `npm run embed` and the eval.

export const MAX_DOCUMENT_CHARS = 20_000;
export const MAX_RULES = 100;
export const MAX_RULE_CHARS = 2_000;

export type Passage = { line: number; content: string };

/** A problem with the document the user can fix; the message is safe to show. */
export class DocumentError extends Error {}

const RULE = /^\s*\d{1,3}[.)]\s+\S/;

export function splitRules(text: string): Passage[] {
  if (text.length > MAX_DOCUMENT_CHARS) {
    throw new DocumentError(`The document is too large: ${text.length} characters, the limit is ${MAX_DOCUMENT_CHARS}. Split it into smaller documents.`);
  }
  const passages: Passage[] = [];
  text.split(/\r?\n/).forEach((raw, i) => {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) return; // blank lines and headings are not rules
    if (RULE.test(raw)) passages.push({ line: i + 1, content: line });
    else if (passages.length > 0) passages[passages.length - 1]!.content += ` ${line}`; // the rule continues
    // Never drop text silently: the user would think it can be searched.
    else throw new DocumentError(`Line ${i + 1} is not part of a numbered rule. Number every rule ("1. ...", "2. ..."); only headings starting with # may come before the first rule.`);
  });
  if (passages.length === 0) throw new DocumentError('No numbered rules found. Write each rule on its own line, starting "1. ", "2. " and so on.');
  if (passages.length > MAX_RULES) throw new DocumentError(`Too many rules: ${passages.length}, the limit is ${MAX_RULES}. Split the document.`);
  const long = passages.find((p) => p.content.length > MAX_RULE_CHARS);
  if (long) throw new DocumentError(`The rule on line ${long.line} is too long (over ${MAX_RULE_CHARS} characters). Split it into shorter rules.`);
  return passages;
}

/** What is embedded for a passage: the title gives a short rule its subject. */
export function passageText(title: string, content: string): string {
  return `${title}: ${content.replace(/^\d{1,3}[.)]\s+/, "")}`;
}

/** What is embedded for a product. */
export function productText(name: string, description: string): string {
  return `${name}: ${description}`;
}

/** The title of a policy file: its first "# " heading, or the id. */
export function titleOf(text: string, fallback: string): string {
  return /^#\s+(.+)$/m.exec(text)?.[1]?.trim() ?? fallback;
}
