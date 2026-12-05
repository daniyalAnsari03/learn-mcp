import type { ClientMetadataResourceFetch } from "@better-auth/oauth-provider";

// Client ID Metadata Documents (CIMD): a client such as ChatGPT gives us a
// URL as its client_id, and WE fetch that URL to learn its name and redirect
// URIs. Fetching a URL that a stranger chose is dangerous (SSRF), so this
// transport is strict:
//  - https only, on a normal port, with no credentials in the URL
//  - no IP-address hosts, localhost or internal-looking names
//  - redirects are never followed (a redirect could point anywhere)
//  - a small time limit
// 304 Not Modified is allowed through: Better Auth revalidates its cached
// copy with If-None-Match, and a 304 is a normal answer to that.
//
// LIMIT, stated plainly: these checks look at the URL text only. A Worker
// cannot resolve a name and pin its address the way the Node transport does,
// so we rely on Cloudflare not letting a Worker's fetch() reach private or
// internal addresses. That is a platform behaviour we have NOT tested
// ourselves (DNS rebinding included). Treat this as defence in depth, not as
// complete SSRF protection.

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const TIMEOUT_MS = 5000;
// A client metadata document is a small JSON file. Anything bigger is refused.
const MAX_BYTES = 64 * 1024;

export function isAllowedMetadataUrl(raw: string | URL): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  const host = url.hostname.toLowerCase();
  if (!host.includes(".")) return false; // "localhost", "intranet"
  if (host.endsWith(".local") || host.endsWith(".internal") || host.endsWith(".localhost")) return false;
  if (host.startsWith("[") || /^[0-9.]+$/.test(host)) return false; // IPv6 or IPv4 literal
  return true;
}

/** Builds the transport. `fetcher` is injectable so tests need no network. */
export function createCimdFetch(fetcher: typeof fetch = fetch): ClientMetadataResourceFetch {
  return async (input, init) => {
    const target = input instanceof Request ? input.url : input;
    if (!isAllowedMetadataUrl(target)) throw new Error("Client metadata URL is not allowed");
    const response = await fetcher(input, {
      ...init,
      redirect: "manual",
      // Our own time limit always applies, even when the caller passes a signal.
      signal: init?.signal ? AbortSignal.any([init.signal, AbortSignal.timeout(TIMEOUT_MS)]) : AbortSignal.timeout(TIMEOUT_MS),
    });
    // With redirect: "manual", some runtimes hide the status behind an
    // opaque response. Treat both shapes as a refused redirect.
    if ((response.type as string) === "opaqueredirect" || REDIRECT_STATUSES.has(response.status)) {
      throw new Error("Client metadata URL redirected; redirects are not followed");
    }
    return limitBody(response);
  };
}

/** Reads at most MAX_BYTES of the body; refuses a bigger document. A 304 has no body. */
async function limitBody(response: Response): Promise<Response> {
  if (!response.body) return response;
  const declared = Number(response.headers.get("content-length") ?? 0);
  if (declared > MAX_BYTES) throw new Error("Client metadata document is too large");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      throw new Error("Client metadata document is too large");
    }
    chunks.push(value);
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    body.set(c, offset);
    offset += c.byteLength;
  }
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}

export const fetchClientMetadataResource = createCimdFetch();
