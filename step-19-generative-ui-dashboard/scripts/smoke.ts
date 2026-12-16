// npm run smoke -- https://learn-mcp-step-19-staging.daniyal-fde3.workers.dev
//
// Step 18: a quick check right after a deploy (CI runs it after staging and
// after production). It needs no account and no token, and proves only that
// the Worker is up and still refuses strangers:
//   1. POST /mcp tools/list WITHOUT a token -> 401 with a WWW-Authenticate
//      header that points at the OAuth metadata (sign-in is required).
//   2. GET /.well-known/oauth-protected-resource -> 200, and its "resource"
//      is exactly <base>/mcp (the token audience; a wrong URL breaks sign-in).
// Exit 1 if either fails, so a bad release is caught before anyone uses it.
export {}; // a module, so top-level await is allowed

const base = (process.argv[2] ?? "").replace(/\/+$/, "");
if (base !== "http://localhost:8787" && !/^https:\/\/[a-z0-9.-]+$/i.test(base)) {
  console.error("Usage: npm run smoke -- https://<worker-host>   (no path, no trailing slash)");
  process.exit(1);
}

let failed = false;
function check(ok: boolean, what: string): void {
  console.log(`${ok ? "PASS" : "FAIL"} ${what}`);
  if (!ok) failed = true;
}

// Each request gives up after 15 seconds (review fix B2): a stalled Worker or
// network fails the smoke check clearly instead of hanging the CI job.
const TIMEOUT_MS = 15_000;
async function get(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    const reason = error instanceof Error && error.name === "TimeoutError" ? `no answer in ${TIMEOUT_MS / 1000}s` : String(error);
    console.error(`FAIL ${url}: ${reason}`);
    console.error("Smoke check FAILED: roll back (see RELEASE.md).");
    process.exit(1);
  }
}

const mcp = await get(`${base}/mcp`, {
  method: "POST",
  headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
});
check(mcp.status === 401, `POST /mcp without a token is refused (got ${mcp.status})`);
check((mcp.headers.get("www-authenticate") ?? "").includes("resource_metadata"), "401 names the OAuth resource metadata");

const prm = await get(`${base}/.well-known/oauth-protected-resource`);
check(prm.status === 200, `OAuth protected-resource metadata is published (got ${prm.status})`);
if (prm.status === 200) {
  const body = (await prm.json()) as { resource?: string };
  check(body.resource === `${base}/mcp`, `metadata resource is ${base}/mcp (got ${body.resource ?? "nothing"})`);
}

if (failed) {
  console.error("Smoke check FAILED: roll back (see RELEASE.md).");
  process.exit(1);
}
console.log("Smoke check passed.");
