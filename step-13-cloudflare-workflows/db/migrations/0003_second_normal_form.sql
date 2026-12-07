-- 0003: SECOND NORMAL FORM (2NF)
--
-- Rule: in a table with a composite key, every other column depends on the
-- WHOLE key, not on part of it.
-- The 1NF key is (org_id, order_id, product_name). Broken by:
--   * order_date, customer_name, customer_email, customer_city depend on
--     the order alone (part of the key), so they repeat on every line.
--   * category and the catalog price depend on the product alone.
--
-- Fix: three tables, each about one thing.
--   orders      key (org_id, order_id)              facts about the order
--   products    key (org_id, product_id)            facts about the product
--   order_items key (org_id, order_id, product_id)  facts about ONE line: quantity, unit_price
--
-- The company (org_id) is part of every key and every foreign key, so a row
-- can never point at another company's row (book lesson 19.7).
--
-- When a fact had several values in the spreadsheet (a product with two
-- category spellings, a price that went up), we keep the value from the
-- LATEST sale. unit_price stays on order_items as a copy on purpose: the
-- price at the time of sale must not change when the catalog price does.

CREATE TABLE products (
  org_id      text NOT NULL,
  product_id  integer NOT NULL CHECK (product_id > 0),
  name        text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  category    text NOT NULL,            -- moved to its own table in 3NF
  list_price  numeric(12, 2) NOT NULL CHECK (list_price >= 0), -- today's catalog price
  PRIMARY KEY (org_id, product_id),
  UNIQUE (org_id, name)
);

INSERT INTO products (org_id, product_id, name, category, list_price)
SELECT org_id, row_number() OVER (PARTITION BY org_id ORDER BY product_name), product_name, category, unit_price
FROM (
  SELECT DISTINCT ON (org_id, product_name) org_id, product_name, category, unit_price
  FROM staging.sales_1nf
  ORDER BY org_id, product_name, order_date DESC, order_id DESC -- the latest sale wins
) AS latest;

CREATE TABLE orders (
  org_id          text NOT NULL,
  order_id        text NOT NULL CHECK (length(order_id) BETWEEN 1 AND 50),
  order_date      date NOT NULL,
  customer_name   text NOT NULL,        -- moved to customers in 3NF
  customer_email  text NOT NULL,        -- moved to customers in 3NF
  customer_city   text NOT NULL,        -- moved to customers in 3NF
  PRIMARY KEY (org_id, order_id)
);

INSERT INTO orders (org_id, order_id, order_date, customer_name, customer_email, customer_city)
SELECT DISTINCT ON (org_id, order_id) org_id, order_id, order_date, customer_name, customer_email, customer_city
FROM staging.sales_1nf
ORDER BY org_id, order_id;

CREATE TABLE order_items (
  org_id      text NOT NULL,
  order_id    text NOT NULL,
  product_id  integer NOT NULL,
  quantity    integer NOT NULL CHECK (quantity > 0),
  unit_price  numeric(12, 2) NOT NULL CHECK (unit_price >= 0), -- copy on purpose: the price on the day of sale
  PRIMARY KEY (org_id, order_id, product_id),
  FOREIGN KEY (org_id, order_id) REFERENCES orders (org_id, order_id) ON DELETE CASCADE,
  FOREIGN KEY (org_id, product_id) REFERENCES products (org_id, product_id)
);

INSERT INTO order_items (org_id, order_id, product_id, quantity, unit_price)
SELECT s.org_id, s.order_id, p.product_id, s.quantity, s.unit_price
FROM staging.sales_1nf AS s
JOIN products AS p ON p.org_id = s.org_id AND p.name = s.product_name;

CREATE INDEX order_items_product ON order_items (org_id, product_id);
