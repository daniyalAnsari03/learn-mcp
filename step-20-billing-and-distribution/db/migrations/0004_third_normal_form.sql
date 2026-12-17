-- 0004: THIRD NORMAL FORM (3NF)
--
-- Rule: no column depends on another NON-key column. Each fact is stored
-- once, in the table it describes.
-- Broken by:
--   * orders.customer_name and orders.customer_city depend on
--     orders.customer_email (a non-key column), not on the order. So the same
--     customer repeats on every order, and can show two cities.
--   * products.category is a name typed again on every product, so it can be
--     spelled two ways ("Grocery", "Groceries") and a rename touches many rows.
--
-- Fix: customers and categories get their own tables, and orders and
-- products point to them with a key. Then the old text columns are dropped.
-- A customer's name and city come from their LATEST order (the city they
-- moved to, and the corrected spelling of their name).

CREATE TABLE categories (
  org_id       text NOT NULL,
  category_id  integer NOT NULL CHECK (category_id > 0),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
  PRIMARY KEY (org_id, category_id),
  UNIQUE (org_id, name)
);

INSERT INTO categories (org_id, category_id, name)
SELECT org_id, row_number() OVER (PARTITION BY org_id ORDER BY category), category
FROM (SELECT DISTINCT org_id, category FROM products) AS c;

ALTER TABLE products ADD COLUMN category_id integer;
UPDATE products AS p SET category_id = c.category_id
FROM categories AS c WHERE c.org_id = p.org_id AND c.name = p.category;
ALTER TABLE products ALTER COLUMN category_id SET NOT NULL;
ALTER TABLE products ADD FOREIGN KEY (org_id, category_id) REFERENCES categories (org_id, category_id);
ALTER TABLE products DROP COLUMN category;

CREATE TABLE customers (
  org_id       text NOT NULL,
  customer_id  integer NOT NULL CHECK (customer_id > 0),
  name         text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  email        text NOT NULL CHECK (email LIKE '%_@_%'),
  city         text NOT NULL CHECK (length(city) BETWEEN 1 AND 100),
  PRIMARY KEY (org_id, customer_id),
  UNIQUE (org_id, email)
);

INSERT INTO customers (org_id, customer_id, name, email, city)
SELECT org_id, row_number() OVER (PARTITION BY org_id ORDER BY customer_email), customer_name, customer_email, customer_city
FROM (
  SELECT DISTINCT ON (org_id, customer_email) org_id, customer_email, customer_name, customer_city
  FROM orders
  ORDER BY org_id, customer_email, order_date DESC, order_id DESC -- the latest order wins
) AS latest;

ALTER TABLE orders ADD COLUMN customer_id integer;
UPDATE orders AS o SET customer_id = c.customer_id
FROM customers AS c WHERE c.org_id = o.org_id AND c.email = o.customer_email;
ALTER TABLE orders ALTER COLUMN customer_id SET NOT NULL;
ALTER TABLE orders ADD FOREIGN KEY (org_id, customer_id) REFERENCES customers (org_id, customer_id);
ALTER TABLE orders DROP COLUMN customer_name, DROP COLUMN customer_email, DROP COLUMN customer_city;

CREATE INDEX orders_customer ON orders (org_id, customer_id);
CREATE INDEX orders_date ON orders (org_id, order_date);
