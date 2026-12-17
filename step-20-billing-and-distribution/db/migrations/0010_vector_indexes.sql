-- 0010: VECTOR INDEXES (step 8, book lesson 19.14)
--
-- HNSW finds near neighbours without comparing the question with every row.
-- It is APPROXIMATE: it trades a little exactness for speed. At a few dozen
-- passages Postgres correctly ignores it (a scan is faster and exact); it
-- starts to matter at many thousands of passages. vector_cosine_ops matches
-- the <=> operator the searches use.
--
-- The index covers all companies' rows, but it is only a way to FIND rows:
-- row-level security still decides which ones a query may see.

CREATE INDEX policy_passages_embedding_hnsw ON policy_passages USING hnsw (embedding vector_cosine_ops);
CREATE INDEX products_description_embedding_hnsw ON products USING hnsw (description_embedding vector_cosine_ops);
