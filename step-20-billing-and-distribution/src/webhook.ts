// Step 15: delivering events to a WEBHOOK (the Events extension's webhook
// mode, which is the one ChatGPT supports today).
//
// A webhook URL is chosen by the client, so calling it is calling a URL a
// stranger picked (SSRF). We check every URL OURSELVES instead of trusting
// the platform to block internal addresses:
//   1. the text of the URL: https only, port 443, no user:password, no IP
//      literal, no localhost / .local / .internal / single-label names;
//   2. the addresses the name resolves to (DNS over HTTPS), refused if ANY is
//      in a special-purpose range (private, loopback, link-local, CGNAT,
//      documentation, multicast, ...). Checked at subscribe time AND again
//      before every delivery, because DNS can change;
//   3. redirects are never followed (a redirect could point anywhere), and
//      every call has a 5 second time limit.
// LIMIT, stated plainly: a Worker cannot pin the address it checked, so a
// name that changes its answer between our check and the fetch (DNS
// rebinding) is not fully stopped by us. Defence in depth, not a guarantee.
//
// Signing follows Standard Webhooks, as the spec asks:
//   webhook-signature: v1,<base64 HMAC-SHA256 of "<webhook-id>.<webhook-timestamp>.<body>">
// keyed with the secret the client gave (whsec_ + base64 of 24 to 64 bytes).
//
// Plain TypeScript with an injectable fetch, so tests need no network.

export type Fetcher = (input: string, init?: RequestInit) => Promise<Response>;

export const WEBHOOK_TIMEOUT_MS = 5000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** The text check (step 1). Returns the reason a URL is refused, or null. */
export function webhookUrlProblem(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return "delivery.url is not a valid URL.";
  }
  if (raw.length > 500) return "delivery.url is too long (500 characters at most).";
  if (url.protocol !== "https:") return "delivery.url must use https.";
  if (url.username || url.password) return "delivery.url must not contain a user name or password.";
  if (url.port && url.port !== "443") return "delivery.url must use the standard https port (443).";
  const host = url.hostname.toLowerCase();
  if (host.startsWith("[") || /^[0-9.]+$/.test(host) || /^0x/i.test(host)) return "delivery.url must use a host name, not an IP address.";
  if (!host.includes(".")) return "delivery.url must use a full public host name.";
  if (/\.(local|localhost|internal|home\.arpa|lan|intranet|corp)$/.test(host) || host === "localhost") return "delivery.url must be a public host, not a local or internal name.";
  return null;
}

// ---- step 2: the resolved addresses

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  let n = 0;
  for (const p of parts) {
    if (!/^[0-9]{1,3}$/.test(p) || Number(p) > 255) return null;
    n = n * 256 + Number(p);
  }
  return n;
}

// IANA IPv4 special-purpose ranges (plus multicast and reserved): never a webhook target.
const SPECIAL_V4: [string, number][] = [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
];

export function isSpecialIPv4(ip: string): boolean {
  const n = ipv4ToInt(ip);
  if (n === null) return true; // not a clean address: refuse
  return SPECIAL_V4.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return ((n & mask) >>> 0) === ((ipv4ToInt(base)! & mask) >>> 0);
  });
}

/** IPv6: only global unicast (2000::/3) is allowed, minus its special parts. IPv4-mapped addresses are checked as IPv4. */
export function isSpecialIPv6(ip: string): boolean {
  const a = ip.toLowerCase();
  const mapped = /^::ffff:([0-9.]+)$/.exec(a);
  if (mapped) return isSpecialIPv4(mapped[1]!);
  if (!/^[0-9a-f:]+$/.test(a)) return true;
  const first = parseInt(a.split(":")[0] || "0", 16);
  if ((first & 0xe000) !== 0x2000) return true; // not 2000::/3: loopback, unique-local, link-local, multicast, ...
  if (a.startsWith("2001:db8:") || a.startsWith("2002:")) return true; // documentation, 6to4
  if (/^2001:0?[0-1]?[0-9a-f]?:/.test(a) && parseInt(a.split(":")[1] || "0", 16) < 0x200) return true; // 2001::/23 (IETF special)
  return false;
}

type DnsAnswer = { Status?: number; Answer?: { type: number; data: string }[] };

/**
 * Resolves the host with DNS over HTTPS and refuses it if it has no address
 * or ANY address is special. Returns the reason, or null when it is public.
 */
export async function resolvedAddressProblem(host: string, fetcher: Fetcher): Promise<string | null> {
  const addresses: string[] = [];
  for (const type of ["A", "AAAA"] as const) {
    let answer: DnsAnswer;
    try {
      const response = await fetcher(`https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(host)}&type=${type}`, {
        headers: { accept: "application/dns-json" },
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      });
      if (!response.ok) return "the webhook host name could not be looked up.";
      answer = (await response.json()) as DnsAnswer;
    } catch {
      return "the webhook host name could not be looked up.";
    }
    for (const a of answer.Answer ?? []) {
      if (a.type === 1) addresses.push(a.data);
      if (a.type === 28) addresses.push(a.data);
    }
  }
  if (addresses.length === 0) return "the webhook host name has no address.";
  const bad = addresses.find((ip) => (ip.includes(":") ? isSpecialIPv6(ip) : isSpecialIPv4(ip)));
  return bad ? "the webhook host name points to a private, local or reserved address." : null;
}

/** Both checks (text, then DNS). Returns the reason a URL is refused, or null. */
export async function checkWebhookUrl(raw: string, fetcher: Fetcher): Promise<string | null> {
  return webhookUrlProblem(raw) ?? (await resolvedAddressProblem(new URL(raw).hostname.toLowerCase(), fetcher));
}

// ---- the secret and the signature

const SECRET = /^whsec_([A-Za-z0-9+/]+={0,2})$/;

/** The key bytes of a whsec_ secret, or null if it is not 24 to 64 random bytes in base64. */
export function secretKeyBytes(secret: string): Uint8Array | null {
  const m = SECRET.exec(secret);
  if (!m) return null;
  let bytes: Uint8Array;
  try {
    bytes = Uint8Array.from(atob(m[1]!), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
  return bytes.length >= 24 && bytes.length <= 64 ? bytes : null;
}

/** Standard Webhooks signature: v1,<base64 HMAC-SHA256 over "<id>.<timestamp>.<body>">. */
export async function signWebhook(secret: string, id: string, timestamp: number, body: string): Promise<string> {
  const key = secretKeyBytes(secret);
  if (!key) throw new Error("bad webhook secret");
  const cryptoKey = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", cryptoKey, new TextEncoder().encode(`${id}.${timestamp}.${body}`)));
  return `v1,${btoa(String.fromCharCode(...mac))}`;
}

export type WebhookTarget = { id: string; url: string; secret: string };

/** The most of an answer we ever read: only the verification challenge needs it. */
export const MAX_ANSWER_BYTES = 2000;

/**
 * Reads at most MAX_ANSWER_BYTES of a body, then cancels the rest (second-AI
 * review: never read a large or endless answer into memory). null if the body
 * breaks while being read.
 */
async function readBounded(response: Response): Promise<string | null> {
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (size < MAX_ANSWER_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.byteLength;
    }
  } catch {
    return null;
  } finally {
    await reader.cancel().catch(() => {});
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(all.slice(0, MAX_ANSWER_BYTES));
}

export type SendResult = { ok: true } | { ok: false; reason: "refused_url" | "connection_refused" | "timeout" | "http_4xx" | "http_5xx" | "redirect" | "challenge_failed" };

/** POSTs one signed message. Never follows a redirect; checks the URL and its addresses first, every time. */
export async function sendWebhook(
  target: WebhookTarget,
  messageId: string,
  body: string,
  fetcher: Fetcher,
  options: { readAnswer?: boolean } = {},
  now = Date.now(),
): Promise<SendResult & { text?: string }> {
  if (await checkWebhookUrl(target.url, fetcher)) return { ok: false, reason: "refused_url" };
  const timestamp = Math.floor(now / 1000);
  let response: Response;
  try {
    response = await fetcher(target.url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      headers: {
        "content-type": "application/json",
        "webhook-id": messageId,
        "webhook-timestamp": String(timestamp),
        "webhook-signature": await signWebhook(target.secret, messageId, timestamp, body),
        "x-mcp-subscription-id": target.id,
      },
      body,
    });
  } catch (error) {
    return { ok: false, reason: (error as Error).name === "TimeoutError" ? "timeout" : "connection_refused" };
  }
  const status = response.status;
  const redirected = (response.type as string) === "opaqueredirect" || REDIRECTS.has(status);
  // Only the verification challenge needs the answer. Every other body is
  // cancelled unread: the status alone says whether the event was accepted.
  if (!options.readAnswer || redirected || status >= 300) {
    await response.body?.cancel().catch(() => {});
    if (redirected) return { ok: false, reason: "redirect" };
    if (status >= 500) return { ok: false, reason: "http_5xx" };
    if (status >= 300) return { ok: false, reason: "http_4xx" };
    return { ok: true };
  }
  const text = await readBounded(response);
  return text === null ? { ok: false, reason: "challenge_failed" } : { ok: true, text };
}

/**
 * The verification handshake (the spec's anti-flooding rule): before we send
 * any event to a URL, the endpoint must echo a random challenge we sign with
 * the subscriber's secret. A URL that does not belong to the subscriber (and
 * so does not know the secret) will not answer it, so nobody can make our
 * server flood a third party's endpoint.
 */
export async function verifyEndpoint(target: WebhookTarget, fetcher: Fetcher): Promise<SendResult> {
  const challenge = crypto.randomUUID();
  const sent = await sendWebhook(target, `msg_verification_${challenge.replace(/-/g, "")}`, JSON.stringify({ type: "verification", challenge }), fetcher, { readAnswer: true });
  if (!sent.ok) return sent;
  return sent.text?.includes(challenge) ? { ok: true } : { ok: false, reason: "challenge_failed" };
}
