// Embeddings: turning text into a list of 1,024 numbers. Plain TypeScript, no
// Cloudflare bindings: the Worker passes in env.AI (src/ai.ts), the scripts
// pass in the REST API, and tests use the deterministic test embedder.
//
// THE QUESTION AND THE PASSAGES MUST USE THE SAME MODEL. Each model invents
// its own number space; comparing vectors from two models gives noise, not
// similarity. So every stored vector records its model, and every search
// only looks at vectors made by the model that embedded the question.

export const DIMENSIONS = 1024;
export const BGE_M3 = "@cf/baai/bge-m3";
const BATCH = 50;

export type Embedder = {
  /** Stored beside every vector, and filtered on in every search. */
  model: string;
  /** The lowest cosine similarity a policy passage needs, tuned with `npm run eval:retrieval`. */
  policyThreshold: number;
  /** The same for product descriptions. */
  productThreshold: number;
  embed(texts: string[]): Promise<number[][]>;
};

/** An embedding problem. The message is ours and safe to show to the user. */
export class EmbeddingError extends Error {}

/** Fails loudly unless there is exactly one vector of 1,024 finite numbers per text. */
export function checkVectors(vectors: unknown, expected: number): number[][] {
  if (!Array.isArray(vectors) || vectors.length !== expected) {
    throw new EmbeddingError(`The embeddings model returned ${Array.isArray(vectors) ? vectors.length : "no"} vectors for ${expected} texts.`);
  }
  for (const v of vectors) {
    if (!Array.isArray(v) || v.length !== DIMENSIONS || !v.every((n) => typeof n === "number" && Number.isFinite(n))) {
      throw new EmbeddingError(`The embeddings model returned a vector that is not ${DIMENSIONS} numbers.`);
    }
  }
  return vectors as number[][];
}

/** `run` calls the model for one batch and returns its raw reply: { data: number[][] }. */
export function bgeM3Embedder(run: (texts: string[]) => Promise<unknown>): Embedder {
  return {
    model: BGE_M3,
    // Tuned with npm run eval:retrieval: answered questions scored 0.64 to 0.79,
    // off-topic ones at most 0.44, so 0.55 sits in the gap with room on both sides.
    policyThreshold: 0.55,
    productThreshold: 0.45,
    async embed(texts) {
      const out: number[][] = [];
      for (let i = 0; i < texts.length; i += BATCH) {
        const batch = texts.slice(i, i + BATCH);
        let reply: unknown;
        try {
          reply = await run(batch);
        } catch (error) {
          console.error("[embed] model call failed", (error as Error).name);
          throw new EmbeddingError("The embeddings model could not be reached. Try again in a moment.");
        }
        out.push(...checkVectors((reply as { data?: unknown } | null)?.data, batch.length));
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// The TEST embedder: no network, same text -> same vector, every time. It only
// counts words (each word picks one of the 1,024 slots), so texts that share
// words are close. It knows nothing about meaning: it is for unit tests and
// CI, never for real answers.

const STOPWORDS = new Set(
  "a an and any are as at be but by can do does for from get give have how i if in is it its may me my no not of on or our so than that the their there this to up us we what when which who will with without you your".split(" "),
);

function words(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? [])
    .filter((w) => !STOPWORDS.has(w))
    .map((w) => (w.length > 4 ? w.replace(/(ing|ed|es|s)$/, "") : w.replace(/s$/, "")));
}

function slot(word: string): number {
  let h = 2166136261; // FNV-1a
  for (let i = 0; i < word.length; i++) h = Math.imul(h ^ word.charCodeAt(i), 16777619);
  return (h >>> 0) % DIMENSIONS;
}

export function testVector(text: string): number[] {
  const v = new Array<number>(DIMENSIONS).fill(0);
  const found = words(text);
  for (const w of found.length ? found : [`empty:${text}`]) v[slot(w)] = v[slot(w)]! + 1;
  const length = Math.hypot(...v);
  return v.map((n) => n / length);
}

export const testEmbedder: Embedder = {
  model: "test-word-hash",
  policyThreshold: 0.2,
  productThreshold: 0.15,
  embed: async (texts) => checkVectors(texts.map(testVector), texts.length),
};

// ---------------------------------------------------------------------------

/** pgvector's text form: "[0.1,0.2,...]". Always sent as a query parameter. */
export function toVector(v: number[]): string {
  return `[${v.join(",")}]`;
}

/** 1 = same direction (same meaning), 0 = unrelated. The same as pgvector's 1 - (a <=> b). */
export function cosineSimilarity(a: number[], b: number[]): number {
  let dot = 0;
  let aa = 0;
  let bb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    aa += a[i]! * a[i]!;
    bb += b[i]! * b[i]!;
  }
  return dot / Math.sqrt(aa * bb);
}
