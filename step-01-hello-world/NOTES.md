# Step 01 Notes

**Live MCP URL:** https://learn-mcp-step-01.daniyal-fde.workers.dev/mcp

**Done when** mera learn-mcp-step-01 MCP server Cloudflare Workers par live ho aur Step 01 ke dono tools Claude aur ChatGPT dono mein chal jayein. **Result: haan.**

## What this server does

A minimal remote MCP server for Stockroom on Cloudflare Workers, served at `/mcp` over Streamable HTTP with no auth yet. It has two read-only tools:

- `greet`: takes a required `name` and returns a friendly greeting.
- `get_time`: takes an optional IANA `timezone` (for example `Asia/Karachi`) and returns the current time. Without one it returns UTC. An unknown zone returns a clear, recoverable error (`isError: true`).

`src/index.ts` creates the handler once with Cloudflare's stateless `createMcpHandler`. On every request the handler calls the `createServer` factory in `src/server.ts`, which builds a fresh `McpServer` (MCP SDK v2) and registers the tools. Nothing about a request is kept in module scope.

## Run, test and deploy

Run these inside `step-01-hello-world/`.

```powershell
npm install
npm run typecheck   # wrangler types && tsc (TypeScript only checks, Wrangler bundles)
npm run dev         # local server at http://localhost:8787/mcp
npm test            # Vitest in the Workers runtime: 20 concurrent greet calls (each gets its own name) plus unit tests for both tools
npx wrangler login  # once, with the bootcamp Cloudflare account
npm run deploy      # publishes learn-mcp-step-01 to workers.dev
```

To inspect locally, run `npx @modelcontextprotocol/inspector`, choose Streamable HTTP and connect to `http://localhost:8787/mcp`.

## Connecting the clients

- **Claude (claude.ai and Desktop):** Settings, Connectors, Add custom connector, paste the live URL.
- **ChatGPT:** chatgpt.com/plugins, Add, Add custom MCP server, paste the live URL, and choose **No authentication**. My account has this option.

## Changes from the README and problems solved

- My copy of the README asked for the Workers test pool (`@cloudflare/vitest-pool-workers`). That package is deprecated and renamed to `@cloudflare/vitest-plugin`, so the test uses the new package, which the updated bootcamp README now names too. It still runs inside the Workers runtime.
- In the test, a direct in-runtime fetch sends no `Host` header, and the handler rejects that (DNS-rebinding protection), so the test sets `Host: localhost`.
- Windows needed the Microsoft Visual C++ Redistributable (x64) before `workerd` (the local Workers engine) would start.
- My Cloudflare account had no workers.dev subdomain. Wrangler's onboarding link gave a 404, so I set it in the dashboard (Workers & Pages, Account details, Subdomain). The new subdomain's HTTPS certificate took about 3 minutes.
- ChatGPT first said "Couldn't discover OAuth settings". This server has no auth yet, so choosing **No authentication** fixed it.
- `npm audit` reports a high `ws` advisory inside wrangler and miniflare. They are local dev tools and are not part of the deployed Worker, so I did not run `npm audit fix --force`, which would break the pinned versions.

## What I changed or refused from Claude's proposals

Nahi. Maine Step 01 ke README ko follow kiya aur usi mutabiq kaam kiya.

## Reflection

- **What I learned:** Maine seekha ke har request par naya server banta hai, taake ek user ka jawab doosre ko na mile.
- **What was hard and how I got past it:** Ye kaam pehli dafa kiya, zyada mushkil nahi laga. ChatGPT mein OAuth ka error aaya jo "No authentication" chun kar theek kiya, aur Cloudflare subdomain ka masla dashboard se hal kiya. Bohot maza aa raha hai.
- **What I will learn next on my own:** Khud dekhunga ke tool ki achi description kaise likhte hain.
