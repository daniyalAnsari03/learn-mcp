# Step 04 Notes

**Live MCP URL:** https://learn-mcp-step-04.daniyal-fde.workers.dev/mcp

**Defence video:** https://youtu.be/p_NroKUP2V4

**Done when** har user apne account se sign in kar ke sirf apni company ka aur apna data dekhta hai, kisi doosre user ya company ka nahi, aur company members ki list sirf admin dekh sakta hai, member nahi. **Result: haan.**

## What this server does

The step 03 notes server now needs a sign-in. Better Auth (in the Worker, data in D1 `learn-mcp-step-04-auth`) is the OAuth server, with the organization plugin for companies and roles.

| Tool | Who may use it | Data it sees |
| --- | --- | --- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Any signed-in member | Only the caller's own notes in the caller's company |
| `list_company_members` | Only company admins (a member gets a clear 403 error) | Only the caller's company |

- **Where the company comes from:** the `org_id` claim in the verified access token, picked when the user connects. No tool takes a company or user ID as input.
- **Checked on every request:** `src/mcp-route.ts` verifies the token (signature, issuer, audience, expiry, `mcp:tools` scope), then `src/tenant.ts` checks in D1 that the user is still a member of that company and reads their current role. A removed or demoted user loses access on the next call.
- **Notes keys:** `org:<orgId>:user:<userId>:note:<id>` in KV, built by the tenant helper, so notes are per user inside a company.
- **Sign-up:** every new user gets a personal company and is its admin. The consent page shows which company the connection is for.
- **Clients sign in with CIMD** (Client ID Metadata Documents): the fetch refuses non-https, IP or internal hosts and redirects, has a 5 second limit and a 64 KB size limit.

## Run, test and deploy

```powershell
npm install
npm test            # 59 tests, 7 files
npm run typecheck
npx wrangler d1 migrations apply learn-mcp-step-04-auth --remote   # 0001 auth tables, 0002 one membership per person per company
npm run deploy      # publishes learn-mcp-step-04
```

Secrets: `BETTER_AUTH_SECRET` only in `.dev.vars` (local) and `wrangler secret put` (live). `.dev.vars.example` shows how to make one.

## Testing in Claude and ChatGPT

- **Claude (claude.ai):** signed in, "mere notes dikhao" listed one note: Karachi Foods, call, "Hello from Claude". (`claude.png`)
- **ChatGPT (new account):** signed in as a different user, the same question listed only that account's note: Lahore Traders, meeting, "second company". It did not see the Karachi Foods note. (`chatgpt.png`)
- Live check without a token: `POST /mcp` answers 401 with `WWW-Authenticate: Bearer resource_metadata=... scope="mcp:tools"`.

## Tenant isolation decision

Two accounts made two personal companies. Each token carries its own `org_id`, the membership is re-checked in D1, and the KV key starts with `org:<orgId>:user:<userId>:`, so one account can never read another's notes. Proof: the cross-tenant tests in `test/isolation.test.ts` (forged company claim, removed member, other user's note id, demoted admin), and the Claude vs ChatGPT test above.

## Second AI review (ChatGPT)

ChatGPT reviewed a zip of this folder. Fixed: CIMD timeout now always applies, CIMD size limit (64 KB), unique (company, user) membership (migration 0002), consent page names the company, a user left with no company gets one again, base URL checked once, principal checked with Zod in the handler. Only reworded: the SSRF comment now says the private-network protection is Cloudflare's and was not tested by me. Kept: notes are per user inside a company (step 4 asks for that).

## Changes from the README

- SSO (optional in this step) skipped. SSO README mein optional hai. Uske liye test Okta/Entra chahiye tha aur deadline kam hai, is liye pehle sign-in, companies aur roles mazboot kiye. Baad mein @better-auth/sso se jodunga.

## Known limits

- No way yet to invite a second person into a company; every user has only their personal company.
- Cloudflare's block on private network fetches (SSRF, DNS rebinding) is not verified by my own test.

## What I changed or refused from Claude's proposals

SSO maine khud chhora. ChatGPT review ke points (redirect, size limit, timeout, unique membership, aur tests) maan kar theek kiye. Notes ko company-wide share karne ke bajaye per-user rakha (README ka kehna). Ek chhota type cast rakha kyunki organization API ki types toot jati thin.

## Reflection

- **What I learned:** Auth ka asal kaam yeh hai ke company token se aaye, tool input se nahi.
- **What was hard and how I got past it:** Sab se mushkil galtiyan chhoti thin: secret ke zero bytes, issuer/audience, aur session company se pehle ban jana.
- **What I will learn next on my own:** Aage Neon aur row-level security (Step 5) seekhna hai.
