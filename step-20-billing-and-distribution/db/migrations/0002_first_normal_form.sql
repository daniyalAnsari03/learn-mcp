-- 0002: FIRST NORMAL FORM (1NF)
--
-- Rule: every cell holds ONE value, and there are no repeating groups.
-- Broken by: product_name, category, unit_price and quantity in rows such as
--   'Rice 5kg | Cooking Oil 1L' with prices '1450 | 620' and quantities '2 | 1'.
-- You cannot SUM a cell that says '2 | 1', and you cannot search for one product.
--
-- Fix: split every multi-value row into one row per product. unnest() with
-- several arrays walks them side by side, so the 1st name goes with the 1st
-- price and the 1st quantity. Now price and quantity can be real numbers.
--
-- The key of this table is (org_id, order_id, product_name): one row per
-- product per order. It is in 1NF, but customer and product facts are still
-- repeated on every row, which the next two forms fix.

CREATE TABLE staging.sales_1nf (
  org_id          text NOT NULL,
  order_id        text NOT NULL,
  order_date      date NOT NULL,
  customer_name   text NOT NULL,
  customer_email  text NOT NULL,
  customer_city   text NOT NULL,
  product_name    text NOT NULL,
  category        text NOT NULL,
  unit_price      numeric(12, 2) NOT NULL CHECK (unit_price >= 0),
  quantity        integer NOT NULL CHECK (quantity > 0),
  PRIMARY KEY (org_id, order_id, product_name)
);

INSERT INTO staging.sales_1nf
  (org_id, order_id, order_date, customer_name, customer_email, customer_city, product_name, category, unit_price, quantity)
SELECT f.org_id, f.order_id, f.order_date,
       trim(f.customer_name), lower(trim(f.customer_email)), trim(f.customer_city),
       trim(p.product_name), trim(p.category), trim(p.unit_price)::numeric(12, 2), trim(p.quantity)::integer
FROM staging.flat_sales AS f
CROSS JOIN LATERAL unnest(
  string_to_array(f.product_name, '|'),
  string_to_array(f.category, '|'),
  string_to_array(f.unit_price, '|'),
  string_to_array(f.quantity, '|')
) AS p(product_name, category, unit_price, quantity);
