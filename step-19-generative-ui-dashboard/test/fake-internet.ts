// Step 15, tests only: a tiny FAKE INTERNET for the Worker's outgoing fetch()
// calls (miniflare's outboundService, set in vitest.config.ts). It runs in
// Node, outside the Workers runtime, and answers only for these made-up hosts:
//
//   cloudflare-dns.com/dns-query   DNS over HTTPS for the hosts below
//   hooks.example.com              a webhook receiver that answers the
//                                  verification challenge and RECORDS every
//                                  event it gets, per path; paths starting
//                                  with /fail answer 500 to events
//   private.example.com            resolves to 10.0.0.7 (a private address)
//   nohandshake.example.com        public, but never echoes the challenge
//
// Tests read what a receiver got with GET https://hooks.example.com/__received/<path>.
// Every other request goes to the real network unchanged, so nothing else changes.

type Received = { headers: Record<string, string>; body: string };
const received = new Map<string, Received[]>();

const DNS: Record<string, string> = {
  "hooks.example.com": "93.184.215.14",
  "nohandshake.example.com": "93.184.215.15",
  "private.example.com": "10.0.0.7",
};

export async function fakeInternet(request: Request): Promise<Response> {
  const url = new URL(request.url);
  if (url.hostname === "cloudflare-dns.com" && url.pathname === "/dns-query") {
    const name = url.searchParams.get("name") ?? "";
    const type = url.searchParams.get("type");
    const ip = DNS[name];
    const Answer = ip && type === "A" ? [{ name, type: 1, TTL: 60, data: ip }] : [];
    return Response.json({ Status: 0, Answer }, { headers: { "content-type": "application/dns-json" } });
  }
  if (url.hostname === "hooks.example.com") {
    if (request.method === "GET" && url.pathname.startsWith("/__received/")) {
      return Response.json(received.get(url.pathname.slice("/__received".length)) ?? []);
    }
    const body = await request.text();
    let parsed: { type?: string; challenge?: string } = {};
    try {
      parsed = JSON.parse(body) as typeof parsed;
    } catch {
      /* not JSON */
    }
    if (parsed.type === "verification") return Response.json({ challenge: parsed.challenge });
    if (url.pathname.startsWith("/fail")) return new Response("down", { status: 500 });
    const list = received.get(url.pathname) ?? [];
    list.push({ headers: Object.fromEntries(request.headers), body });
    received.set(url.pathname, list);
    return new Response("ok");
  }
  if (url.hostname === "nohandshake.example.com") return new Response("ok");
  return fetch(request);
}
