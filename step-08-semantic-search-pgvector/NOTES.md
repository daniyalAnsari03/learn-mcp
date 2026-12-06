# Step 08 – Search by meaning with pgvector

**Live /mcp URL:** https://learn-mcp-step-08.daniyal-fde.workers.dev/mcp

Done when: the eval set passes both found-in-top-three and abstain, and each company sees its own discount limit.

## What I built
- Migration 0009: pgvector, `policy_documents` and `policy_passages` (org_id, document_id, line, content, `embedding vector(1024)`, embedding_model), company in every key, forced RLS with USING and WITH CHECK like step 6. Products got a `description` (one sentence each, with an item code) and `description_embedding`.
- Migration 0010: HNSW indexes on both vector columns.
- Embeddings: bge-m3 on Workers AI through the `AI` binding (1,024 numbers, checked on every call). Tests use a deterministic test embedder (`EMBEDDER=test`, `remoteBindings: false`), so they need no network.
- Every stored vector records its model, and every search only compares vectors from the same model, because vectors from two models are not comparable.
- Tools:
  - `search_sales_policy` (read-only): up to 3 rules with document, line and similarity; below the threshold it returns `abstained: true` and tells the model to say the policies don't cover it.
  - `find_products` (read-only): products by meaning from their descriptions.
  - `add_policy_document` (admin only, destructive + idempotent): one passage per numbered rule, replaces the old version in one transaction; clear errors for members, too-large or unnumbered documents.
- Sample policies for two companies in `policies/` (discounts, returns, credit terms). Company A: up to 10% alone, max 15%. Company B: up to 5% alone, max 8%.
- `npm run embed` loads a company's policies and product embeddings (Workers AI token in `.dev.vars` as `WORKERS_AI_API_TOKEN`, not `CLOUDFLARE_API_TOKEN`). `npm run setup-company` does seed + tier + embed for a new company.
- `evals/retrieval.json`: 12 questions (5 answerable + 1 off-topic per company). `npm run eval:retrieval` reports the numbers and fails if they drop below `evals/baseline.json`. CI: `.github/workflows/step-08-retrieval.yml` runs it with the test embedder.

## Retrieval results (real model, bge-m3)
- Found in the top three: **10/10**. Correct abstentions: **2/2**.
- Right answers scored 0.64 to 0.79; off-topic questions scored at most 0.44.
- **Threshold chosen: 0.55**, in the middle of that gap.
- Hybrid search: 3 product-code questions (e.g. `HH-LNDR-1`) were ranked first by meaning 3/3, and by words 3/3. Words added nothing, so I did not add hybrid search.

## EXPLAIN, index and cost
- `npm run explain` (as stockroom_worker, company set): with 13 passages per company, Postgres uses the `org_id` primary key and sorts the rows exactly (0.2 ms). It does not use HNSW, even with sequential scans turned off. At this size that is right: the index matters at many thousands of passages per search.
- With HNSW, RLS filters rows after the index finds them, so searches set `hnsw.iterative_scan` to keep searching until enough of the company's own rows are found.
- Cost: one vector is 1,024 × 4 bytes ≈ 4 KB, so 1,000 passages ≈ 4–5 MB plus the index. bge-m3 costs $0.012 per million input tokens (1,075 neurons per million); 1,000 short passages ≈ 30,000 tokens ≈ 32 neurons, inside the free 10,000 neurons per day.

## Tested
- `npm test`: 12 files, **135/135 pass** (full run); after the review fix, search and RLS files re-run: 17/17 and 19/19 (cross-tenant suite, RLS matrix now includes both new tables and the three new tools). Typecheck passes.
- Tenant isolation test: company B's secret rule is never returned to A or C, even when searched with its exact words, and with the query's own company filter removed RLS still returns nothing.
- Deployed and tested with two companies:
  - Claude, "don's company" (shared, company A policies): 12% discount needs manager approval (discounts, line 4); parking question abstained; "bartan dhone" found Dishwash Liquid (claude.png).
  - ChatGPT, "dins daniyal's company" (dedicated enterprise database, company B policies): 12% not allowed, max 8% (discounts, line 5); parking question abstained (chatgpt.png).
  - Same question, each company got its own rule.

## Changes from the README / my decisions
- No `step-08-dev` Neon branch, to stay inside the free plan's 10 branches; tests create and drop their own temporary databases.
- The eval ranks in memory with the same cosine math, so CI needs no database; `test/search.test.ts` runs the same 12 questions through the real tool on Postgres.
- Product descriptions include an item code, to test search by words beside search by meaning.

## Second AI review (ChatGPT) and what I did
- P1 "no lockfile, `npm ci` fails": the lockfile was only left out of the review zip; it is in the repo. No change.
- P2 "two uploads at once can both say 'new' or pass the 50-document limit": accepted. `storeDocument` now takes a per-company transaction lock first; a new test uploads the same document twice at once and gets one "added", one "replaced" and one whole version.
- P2 "CI eval doesn't run the real SQL": partly accepted. CI stays database-free (no Neon password in GitHub); the same 12 questions run through the real tool on Postgres in `npm test`.

## Project defence
- Video link: DEFENCE_VIDEO_LINK_HERE

## Reflection
- Learned: search by meaning turns text into numbers, and a threshold lets the tool say "not covered" instead of giving the nearest wrong rule.
- Hard: choosing the threshold; I ran the question set with the real model and put it in the gap between right answers and off-topic ones.
- Next: how HNSW behaves with many thousands of passages, and when hybrid search really helps.
