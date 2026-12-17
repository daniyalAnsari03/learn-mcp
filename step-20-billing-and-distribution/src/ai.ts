// The edge between the Worker and Workers AI: the only file that touches the
// AI binding. EMBEDDER=test (set only by the test config) swaps in the
// deterministic embedder, so tests need no network and no Cloudflare login.

import { BGE_M3, bgeM3Embedder, testEmbedder, type Embedder } from "./embedding";

export function embedderFor(env: Env): Embedder {
  if ((env as { EMBEDDER?: string }).EMBEDDER === "test") return testEmbedder;
  return bgeM3Embedder((texts) => env.AI.run(BGE_M3, { text: texts }));
}
