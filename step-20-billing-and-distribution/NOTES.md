# Step 20 – Billing and distribution (Stripe test mode)

**Live /mcp URL:** https://learn-mcp-step-20.daniyal-fde3.workers.dev/mcp

## Done when
Free plan wali company Claude aur ChatGPT dono mein apni monthly limit tak pahunchti hai, Stripe test mode se Pro par upgrade hoti hai, get_my_plan Pro dikhata hai, aur billing attack tests pass hote hain. **Result: haan.**

## What I built
- Plans: Free 300 units/$0, Pro 3,000/$19, Team 15,000/$49 a month. Every tool call costs 1 unit. get_my_plan and upgrade_plan cost 0. A sales report costs 50 units per year (3 years = 150). A bulk import costs 1 + 1 per 50 rows.
- If one action uses more than 10% of the month, the server asks for confirmation first and says the units and the percent.
- Usage is counted in a Durable Object `CompanyUsage`, one per company, named `org:<orgId>` by the tenant helper.
- The tool guard runs in this order on every call: rate limit, identity check, then the plan check. A refused call is written to the audit log as `plan_limit`. Units are refunded if the tool fails.
- `get_my_plan` (with a small widget: plan, usage bar, upgrade button) and `upgrade_plan` (owners and admins only).
- Stripe Checkout and a webhook at `/stripe/webhook` that checks Stripe's signature (wrong signature = 400).
- Migration 0017: `company_plans`, `checkout_sessions`, `stripe_events`, all with `org_id` and forced row-level security.
- DISTRIBUTION.md: the Claude and ChatGPT directory checklists and submission materials. Not submitted.

## How the webhook finds the company
It never trusts Stripe metadata. When upgrade_plan creates a Checkout session, the server saves the session id with the company in `checkout_sessions`. The webhook finds the company from that saved row (by session id, or later by subscription id) through one narrow read-only policy, `billing_lookup`. So a session made for company A can only change A's plan, even if B's id is written in the metadata. Every event id is saved in `stripe_events`, so a repeated event changes nothing, and an event older than the last one applied is ignored.

## Why 20 calls at once can't pass the limit
The Durable Object handles one request at a time for that company. Each call takes its units inside the object before the tool runs. In the test, 20 calls at once with 10 units left gave exactly 10 that ran and 10 refused.

## Tenant isolation
- Claude ran as company A, ChatGPT as company B (a new account). The Worker logs (`cf o11y`) show two different org ids.
- When B started it was on Free with 0 of 300, while A was already on Pro with 155 used. A's usage never counted against B.
- Billing attack tests 19/19: a member's upgrade is refused; A's session with B in the metadata changes only A; an unknown session changes nothing; duplicate and older events; 20 concurrent calls; one company's limit doesn't touch another; a big report asks first; a downgrade stops a queued import and a report.
- Full suite: 324 of 325 passed. The one failure was a Neon connection drop while seeding test data; that file passed 13/13 on rerun. Typecheck and architecture rules R1–R8 passed.

## Results in Claude and ChatGPT
My Claude session read the Worker logs (`cf o11y`) to confirm the calls were real before I kept the screenshots.

| Step | Claude (A) | ChatGPT (B) |
| --- | --- | --- |
| Free plan, 0 of 300 | [01](claude-01-free-plan.png) | [01](chatgpt-01-free-plan.png) |
| 3-year report asks first (150 units, 50%) | [02](claude-02-report-confirm.png) | [02](chatgpt-02-report-confirm.png), [03](chatgpt-03-report-started.png) |
| Second report refused at the limit | [03](claude-03-limit-reached.png) | [04](chatgpt-04-limit-reached.png) |
| Upgrade link, Stripe test card 4242 | [04](claude-04-upgrade-link.png), [05](claude-05-stripe-checkout.png) | [05](chatgpt-05-upgrade-link.png) |
| Back from Stripe | [06](claude-06-billing-done.png) | [06](chatgpt-06-billing-done.png) |
| get_my_plan shows Pro | [claude.png](claude.png) (155 of 3,000) | [chatgpt.png](chatgpt.png) (151 of 3,000) |

## Decisions
- What I changed: Claude also built the ChatGPT directory setting (`DIRECTORY_LISTING`) in code. Prompt 6 only asks to plan it, so I had the code removed. It stays as a plan in DISTRIBUTION.md. I told Claude to do nothing outside the guide.
- What Claude did on its own (and I kept): upgrade_plan costs 0 units, otherwise a company at its limit could not upgrade. The server accepts only `sk_test_` keys. The first deploy used "not-set" placeholders for the Stripe secrets, then I set the real ones myself with `cf workers secrets update`. Four slow tests got a longer timeout (Neon in Singapore), and the events "overlapping drain" test now waits for the published mark instead of reading it too early.

## Known limits
- Claude and ChatGPT both showed the plain upgrade link, not a URL-elicitation popup. The elicitation path is built and tested in code only.
- New sign-up companies have no demo data, so the reports show 0 orders. The units were still counted.
- I used two accounts for the ChatGPT test, because company A was already on Pro.
- ARCHITECTURE.md rule R4 does not mention the Stripe keys yet.
- DISTRIBUTION.md was prepared, not submitted to any directory.

## Problems and how I solved them
- Stripe does not support Pakistan. I made the sandbox with United States as the country. Checkout showed PKR, which is only Stripe converting $19.
- ChatGPT once answered "Free plan" without calling the tool. The logs showed no call. After turning on the step-20 app in the chat, the call reached the server.
- My internet went down during the final test run. I re-ran the part that failed.

## Reflection
- What I learned: Stripe webhook mein company metadata se nahi, apne saved record se nikalni hai. Aur limit Durable Object mein rakhne se 20 calls ek saath bhi limit paar nahi kar sakti.
- What was hard and how I got past it: Stripe mein Pakistan nahi tha aur pehli deploy secrets ki wajah se fail hui. US sandbox banaya, placeholder se deploy kiya, phir asli secrets khud lagaye.
- What I will learn next on my own: Stripe live mode aur directory submission asal mein kaise hoti hai, aur step 21 capstone mein sab ko ek product mein jorna.
