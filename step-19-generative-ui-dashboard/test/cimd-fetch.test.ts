import { describe, expect, it } from "vitest";
import { createCimdFetch, isAllowedMetadataUrl } from "../src/cimd-fetch";

const answer = (status: number, headers: Record<string, string> = {}) =>
  (async () => new Response(status === 304 ? null : "{}", { status, headers })) as typeof fetch;

describe("Client ID Metadata Document fetcher", () => {
  it("refuses every redirect status", async () => {
    for (const status of [301, 302, 303, 307, 308]) {
      const f = createCimdFetch(answer(status, { location: "https://evil.example/" }));
      await expect(f("https://client.example.com/oauth/client.json")).rejects.toThrow(/redirect/i);
    }
  });

  it("lets 304 Not Modified through (Better Auth revalidates with If-None-Match)", async () => {
    const f = createCimdFetch(answer(304));
    const response = await f("https://client.example.com/oauth/client.json", { headers: { "If-None-Match": '"abc"' } });
    expect(response.status).toBe(304);
  });

  it("returns a normal 200 and asks fetch not to follow redirects", async () => {
    let seen: RequestInit | undefined;
    const f = createCimdFetch((async (_input: RequestInfo | URL, init?: RequestInit) => {
      seen = init;
      return new Response("{}", { status: 200 });
    }) as typeof fetch);
    expect((await f("https://client.example.com/c.json")).status).toBe(200);
    expect(seen?.redirect).toBe("manual");
  });

  it("refuses http, IP addresses, localhost, internal names, credentials and odd ports", () => {
    for (const bad of [
      "http://client.example.com/c.json",
      "https://127.0.0.1/c.json",
      "https://169.254.169.254/latest/meta-data",
      "https://[::1]/c.json",
      "https://localhost/c.json",
      "https://intranet/c.json",
      "https://db.internal/c.json",
      "https://user:pass@client.example.com/c.json",
      "https://client.example.com:8443/c.json",
      "not a url",
    ]) {
      expect(isAllowedMetadataUrl(bad), bad).toBe(false);
    }
    expect(isAllowedMetadataUrl("https://chatgpt.com/oauth/client.json")).toBe(true);
  });

  it("refuses a document bigger than 64 KB, declared or streamed", async () => {
    const declared = createCimdFetch((async () => new Response("{}", { status: 200, headers: { "content-length": "999999" } })) as typeof fetch);
    await expect(declared("https://client.example.com/c.json")).rejects.toThrow(/too large/);
    const streamed = createCimdFetch((async () => new Response("x".repeat(70_000), { status: 200 })) as typeof fetch);
    await expect(streamed("https://client.example.com/c.json")).rejects.toThrow(/too large/);
    const small = createCimdFetch((async () => new Response('{"client_name":"ok"}', { status: 200 })) as typeof fetch);
    expect(await (await small("https://client.example.com/c.json")).json()).toEqual({ client_name: "ok" });
  });

  it("keeps its own time limit even when the caller passes a signal", async () => {
    let seen: AbortSignal | undefined;
    const f = createCimdFetch((async (_i: RequestInfo | URL, init?: RequestInit) => {
      seen = init?.signal ?? undefined;
      return new Response("{}", { status: 200 });
    }) as typeof fetch);
    const caller = new AbortController();
    await f("https://client.example.com/c.json", { signal: caller.signal });
    expect(seen).toBeDefined();
    expect(seen).not.toBe(caller.signal); // a combined signal, so the timeout still applies
  });

  it("never calls the network for a refused URL", async () => {
    let called = false;
    const f = createCimdFetch((async () => { called = true; return new Response("{}"); }) as typeof fetch);
    await expect(f("https://10.0.0.1/c.json")).rejects.toThrow();
    expect(called).toBe(false);
  });
});
