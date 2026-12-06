-- 0009: SEARCH BY MEANING (step 8, book lessons 19.13 to 19.15)
--
-- A policy document is split into PASSAGES, one per numbered rule. Each
-- passage keeps its document and line number (the citation) and an EMBEDDING:
-- 1,024 numbers made by the bge-m3 model, so texts with a similar meaning get
-- similar numbers. pgvector adds the "vector" column type and the <=>
-- (cosine distance) operator.
--
-- embedding_model records which embedder made each vector. Vectors from
-- different models cannot be compared, so every search filters on it.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE policy_documents (
  org_id       text NOT NULL,
  document_id  text NOT NULL CHECK (document_id ~ '^[a-z0-9][a-z0-9-]{0,59}$'),
  title        text NOT NULL CHECK (length(title) BETWEEN 1 AND 120),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  updated_by   text NOT NULL,
  PRIMARY KEY (org_id, document_id)
);

CREATE TABLE policy_passages (
  org_id           text NOT NULL,
  document_id      text NOT NULL,
  line             integer NOT NULL CHECK (line >= 1),
  content          text NOT NULL CHECK (length(content) BETWEEN 1 AND 2000),
  embedding        vector(1024) NOT NULL,
  embedding_model  text NOT NULL,
  -- The company is in every key, so a passage can only belong to a document
  -- of the SAME company.
  PRIMARY KEY (org_id, document_id, line),
  FOREIGN KEY (org_id, document_id) REFERENCES policy_documents (org_id, document_id) ON DELETE CASCADE
);

-- Products get one plain sentence, and its embedding (filled by `npm run embed`).
ALTER TABLE products ADD COLUMN description text CHECK (length(description) BETWEEN 1 AND 500);
ALTER TABLE products ADD COLUMN description_embedding vector(1024);
ALTER TABLE products ADD COLUMN embedding_model text;

-- The sample products (this runs as the owner, for every company that has them).
UPDATE products AS p SET description = d.description
FROM (VALUES
  ('Basmati Rice 5kg',      'Long grain basmati rice in a 5 kg bag for daily cooking, biryani and pulao. Item code GR-RICE-5.'),
  ('Bath Soap 3-pack',      'Three bars of scented bath soap for washing hands and body. Item code PC-SOAP-3.'),
  ('Black Tea 450g',        'Strong black tea leaves, 450 g pack, for making hot chai. Item code BV-TEA-450.'),
  ('Cooking Oil 1L',        'Refined vegetable cooking oil in a 1 litre bottle for frying and curries. Item code GR-OIL-1.'),
  ('Dishwash Liquid 500ml', 'Lemon liquid soap for cleaning plates, pots and kitchen utensils, 500 ml. Item code HH-DISH-500.'),
  ('Floor Cleaner 1L',      'Disinfectant liquid for mopping floors and tiles, 1 litre bottle. Item code HH-FLOR-1.'),
  ('Laundry Powder 1kg',    'Detergent powder for washing clothes by hand or machine, 1 kg. Item code HH-LNDR-1.'),
  ('Mango Juice 1L',        'Sweet mango fruit drink in a 1 litre carton, best served chilled. Item code BV-MNGO-1.'),
  ('Mineral Water 1.5L',    'Sealed bottle of drinking water, 1.5 litres. Item code BV-WATR-15.'),
  ('Red Lentils 1kg',       'Split red lentils (masoor dal), 1 kg, a cheap source of protein. Item code GR-DAAL-1.'),
  ('Saffron 1g',            'Premium saffron threads, 1 g, a costly spice for colour and aroma in sweets and rice. Item code GR-SAFR-1.'),
  ('Shampoo 400ml',         'Hair shampoo in a 400 ml bottle for washing and softening hair. Item code PC-SHMP-400.'),
  ('Sugar 1kg',             'White refined sugar, 1 kg, for sweetening tea and baking. Item code GR-SUGR-1.'),
  ('Toothpaste 150g',       'Fluoride toothpaste, 150 g tube, for cleaning teeth and fresh breath. Item code PC-TPST-150.')
) AS d(name, description)
WHERE p.name = d.name;

-- Row-level security, exactly like step 6.
ALTER TABLE policy_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_documents FORCE ROW LEVEL SECURITY;
ALTER TABLE policy_passages  ENABLE ROW LEVEL SECURITY;
ALTER TABLE policy_passages  FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON policy_documents FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));
CREATE POLICY tenant_isolation ON policy_passages FOR ALL TO PUBLIC
  USING (org_id = current_setting('app.tenant_id', true))
  WITH CHECK (org_id = current_setting('app.tenant_id', true));

-- The server adds and replaces documents (add_policy_document). Replacing
-- means deleting the old passages; documents themselves are never deleted.
GRANT SELECT, INSERT, UPDATE ON policy_documents TO stockroom_app;
GRANT SELECT, INSERT, DELETE ON policy_passages TO stockroom_app;
REVOKE TRUNCATE ON policy_documents, policy_passages FROM PUBLIC, CURRENT_USER;
