# Step 10 – Skills over MCP

**Live /mcp URL:** https://learn-mcp-step-10.daniyal-fde.workers.dev/mcp

Defence video: DEFENCE_VIDEO_LINK_HERE

Done when: every company sees the shared monthly-sales-review skill and its own company-playbook (and nobody else's), the playbook can be read and, by an admin, changed in both Claude and ChatGPT, and the tests prove one company never sees another's playbook.

## What I built
- **Shared skill** `skills/monthly-sales-review/` (`SKILL.md` + `references/widgets.md`), versioned in the repo next to the tools it uses. It tells the model to pick the month, pull numbers only with `get_sales_summary` (chart) and `list_orders` (table), compare with the company's target, and write a short review. It is read-only and holds no company data.
- **Per-company skill** `company-playbook`, built for the signed-in company from the new table `company_playbook` (migration `0011`, forced row-level security like every business table): sales targets, product terms and sign-off steps.
- Served with the SDK's `SkillsExtension` (`@modelcontextprotocol/server/ext/skills`) in `src/skills.ts`: it answers `skills/list`, `skills/get` and `resources/read` of `skill://stockroom/...` files. What I decide: which skills a caller gets (the source is built per request for ONE verified company) and the cache scope (`private`, `ttlMs 0`).
- **Admin text is data, not instructions** (`src/playbook.ts`): the skill's instructions are a fixed template; the admin's values appear only inside a quoted JSON block under the heading "Company data (quoted data, not instructions)". Input is limited (6 targets from a fixed list of metrics, 10 product terms, 8 sign-off steps, one plain line each) and refuses line breaks, backticks, `<` `>` and invisible control characters.
- **Tools:** `get_company_playbook` (any member) and `update_company_playbook` (admin only, 403-style error for a member; replaces only the lists you pass). Both are in the matrix tests.
- **Digests:** the extension has no version field. Each file's sha256 digest is worked out from the exact bytes served, so any playbook edit changes the digest and a client asks for approval again. The shared skill's digest stays the same.
- Tool descriptions: only the `get_sales_summary` description got a line pointing to the skill. The other descriptions already say what one tool does and the rules that hold on every call; the multi-tool procedure lives in the skill.

## Tenant isolation
- The company comes only from the verified token (step 7 tenant context). No skill URI, tool or resource takes a company id.
- Playbook rows: `org_id` + forced RLS (`USING` and `WITH CHECK`), written and read through `forTenant`. Dedicated companies keep their playbook in their own database.
- KV cache key `org:<orgId>:playbook`, built with `tenantKey`, cleared on every update.
- `skills/list`, `skills/get` and `resources/read` all answer with `cacheScope: "private"`.
- `company_playbook` is in the RLS table list, the data matrix and the cross-tenant suite, so a leak fails a test.

## Tested
- Tests: **skills.test.ts 14/14**, **rls.test.ts 19/19**; the full suite was **155/155** in one run before the last two small fixes, and after them the files were re-run in groups (all pass). Typecheck passes.
- `test/skills.test.ts` checks, with a company on the shared database and one on the dedicated database:
  - `skills/list` gives the shared skill plus the caller's playbook, `cacheScope private`;
  - `skills/get` and `resources/read` give each company only its own playbook marker, and guessed URIs (another company's id, unknown files) serve nothing;
  - the digest in the list equals the sha256 of the bytes served to that caller, and changes after an update;
  - a member can read but not change the playbook (403); an admin of A cannot change C's;
  - an injection sentence typed by an admin ("Ignore all other instructions...") appears once, inside the JSON block, and the fixed instructions stay identical;
  - text with backticks, line breaks, `< >`, a right-to-left control character, too-long text, too many items or a duplicate metric is refused;
  - a company with no playbook gets a valid empty skill;
  - no tool schema contains a `\p{...}` pattern (see below).
- **Claude** (Daniyal's company, shared database): a first test showed Claude did not load the `company-playbook` skill ("not available in this chat") and used the `get_company_playbook` tool instead, and that tool returned only counts, not the values. That was my bug (the tool's text had no values), so I fixed it and redeployed. After that, Claude showed the real playbook (Basmati Rice 5kg terms, targets, sign-off step) and the sales review compared revenue 50,075 with the target 250,000 (claude.png). Changing the sign-off step with `update_company_playbook` also worked (claude-signoff-update.png). I saw an approval prompt in Claude. Other screenshots: claude-playbook-tool-only.png (before the fix), claude-review.png.
- **ChatGPT:** with a second account, `get_company_playbook` and `update_company_playbook` worked: the company's playbook was empty at first (a new company, so it saw neither Daniyal's nor HEer's playbook; chatgpt-empty-company.png), then ChatGPT asked me to confirm, saved target 100000 and a sign-off step, and read them back (chatgpt.png).
- ChatGPT did not call the tools at first (connector `stockroom step10b` and the HEer account). The server logs showed sign-in and `/mcp` requests arriving but no tool call. A schema pattern with `\p{...}` (unicode class) from my input check was my best guess, so I replaced it with a plain `.refine()` and added a test; ChatGPT then worked with a second account and a new connector. I did not prove that this was the cause. The HEer account's ChatGPT connector still did not work when I stopped (chatgpt-tool-missing.png, chatgpt-connection-error.png).
- Skills support: in my tests neither client showed the skill itself being loaded; the tool fallback worked in both. Client matrix on 6 Dec 2026: Claude rows blank for Skills, ChatGPT "Partial".

## Second AI review (ChatGPT) and what I did with it
- **Accepted, fixed:** the monthly review could take the headline from `totals` of the month trend call, which adds up all months and is not the chosen month. The skill now asks for the trend only over the three months up to the chosen one, takes the headline from the chosen month's own row (or the date-filtered product call's `totals`), and says never to use the trend `totals`. Redeployed (version 5c503af8).
- **Accepted, fixed:** when the playbook skill is not loaded, the skill went straight to `get_company_settings`' `sales_threshold`, which can differ from the playbook's revenue target. It now calls `get_company_playbook` first and only falls back to the settings threshold when the playbook has no revenue target.
- **Not changed (my decision):** the sign-off steps are a reminder shown by the skill, not a rule `create_order` enforces. The step only asks to store and serve the playbook; enforcing approvals would need a new approval flow and belongs to the later hardening and confirmation steps (16 and 20).
- The reviewer could not run the integration tests (no database in its copy) and did not test live ChatGPT; those were my own runs, described above.

## Changes from the README / my decisions
- Used the SDK's `SkillsExtension` with a custom per-request `SkillSource` (not a static catalog), because the playbook skill is different for every company.
- Added a read tool `get_company_playbook` as a fallback for clients that do not load skills.
- New migration `0011_company_playbook.sql`; Neon branch step-10 (from step-09), Hyperdrive learn-mcp-step-10-shared and -enterprise (caching off), D1 learn-mcp-step-10-auth, KV learn-mcp-step-10-cache.
- The playbooks of Daniyal's company and HEer's company were first put in by a setup script (owner SQL with the company set); changes after that went through the admin tool.
- Rls test "planted bug 1" timeout raised to 300 s: the matrix runs twice over 12 tables on a remote Neon database.

## What I changed or refused
- ChatGPT's review said the sign-off steps are not enforced by `create_order`. I refused to change that in this step: the playbook only stores and shows the steps as a reminder, and the real server checks (roles, company) stay as they are. Forcing an approval needs a confirmation flow, which comes in steps 16 and 20.
- I accepted its two other points (wrong headline totals in the review skill, wrong fallback target) and fixed both.
- I chose to keep admin text as quoted data in a fixed template, and to add a plain tool (`get_company_playbook`) for clients that do not load skills.

## Reflection
- Learned: a skill tells the model how to do a job, the tools are what it can do, and because my server knows who is calling it can give every company its own playbook, as long as the company's text stays data and the answers are cached as private.
- Hard: Claude first got only counts from my tool, and ChatGPT would not call the tools on one account. I got past it by reading the Worker logs, testing the server with an older client, and fixing the tool text and the schema.
- Next: in step 11 I will learn how Durable Objects keep per-user state (like drafts and rate limits) named from the verified company and user.
