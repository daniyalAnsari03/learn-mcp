// Workers AI over HTTPS, for scripts on your own machine (the Worker uses the
// AI binding instead, src/ai.ts). The token is called WORKERS_AI_API_TOKEN on
// purpose: Wrangler would pick up a CLOUDFLARE_API_TOKEN and use it for
// deploys too. It lives only in the git-ignored .dev.vars.
import { BGE_M3, bgeM3Embedder, type Embedder } from "../src/embedding.ts";
import { readDevVar } from "./migrate-lib.ts";

export function restEmbedder(): Embedder {
  const account = readDevVar("WORKERS_AI_ACCOUNT_ID");
  const token = readDevVar("WORKERS_AI_API_TOKEN");
  if (!account || !/^[0-9a-f]{32}$/.test(account) || !token || token.startsWith("replace-")) {
    throw new Error("Set WORKERS_AI_ACCOUNT_ID and WORKERS_AI_API_TOKEN in .dev.vars (see .dev.vars.example).");
  }
  return bgeM3Embedder(async (texts) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${account}/ai/run/${BGE_M3}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ text: texts }),
    });
    if (!response.ok) {
      console.error(`Workers AI answered ${response.status}. Check the account id and that the token has Workers AI permission.`);
      throw new Error("workers-ai");
    }
    return ((await response.json()) as { result: unknown }).result;
  });
}
