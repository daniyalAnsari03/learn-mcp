# Step 05 – Relational databases and normal forms (Neon)

**Live /mcp URL:** https://learn-mcp-step-05.daniyal-fde.workers.dev/mcp

## Done when
Teeno read-only tools (describe_schema, answer_business_question, compare_designs) Claude aur ChatGPT dono mein sahi jawab dete hain, aur har company sirf apna sales data dekhti hai, dusri company ka nahi.

## What I built
- The step 4 server (Better Auth + D1 for sign-in) now reads sales data from **Neon Postgres** with the `pg` driver. KV notes tools and the NOTES binding are gone.
- `db/migrations/0001..0004`: numbered SQL files. `npm run migrate` applies the new ones in order, each in its own transaction, and records them in `schema_migrations` with a checksum. An edited old migration is refused.
- Three read-only tools: `describe_schema`, `answer_business_question` (10 named questions, fixed parameterized SQL), `compare_designs` (flat spreadsheet vs 3NF). Plus `list_company_members` (admin) from step 4.
- Every business row has `org_id`. The company comes only from the verified token; every query has `WHERE org_id = $1`. Tools run inside a `BEGIN READ ONLY` transaction, so they cannot change data even by mistake.
- `npm run seed -- <orgId>` copies the demo company's sample data (`stockroom-demo`) into my own company.

## Tables, rows and keys (with what we created)
- **Table**: one kind of thing, e.g. `customers`. **Row**: one of them, e.g. Ayesha Traders. **Column**: one fact, e.g. `city`.
- **Primary key**: what identifies one row. `orders` uses `(org_id, order_id)`, so `SO-1001` can exist in two companies without clashing.
- **Foreign key**: a column that points at another table's row. `orders (org_id, customer_id) → customers (org_id, customer_id)`. Because `org_id` is inside the key, an order can never point at another company's customer.
- One-to-many: one customer, many orders. Many-to-many: orders ↔ products, through `order_items`.

## The flat spreadsheet and its anomalies (migration 0001)
`staging.flat_sales`: 207 rows, 123 orders, one row per order line, customer and product repeated on every row; 6 rows put several products in one cell (`Rice | Oil`, prices `1450 | 620`).
- **Update anomaly**: `SELECT customer_city, count(*) FROM staging.flat_sales WHERE customer_email = 'ayesha.traders@example.com' GROUP BY 1;` → Karachi 10 rows, Hyderabad 4 rows. She moved, but only some rows were changed. Same with "Bilal Genral Store" (2 rows) vs "Bilal General Store" (7 rows).
- **Insert anomaly**: a new product with no sale yet cannot be added: every row needs an order id, date and customer. We would have to invent a fake order.
- **Delete anomaly**: `Saffron 1g` was sold only once (SO-1045). Delete that order and we also lose that saffron exists, its category and its price.

## 1NF → 2NF → 3NF
**1NF (0002)** Rule: one value per cell, no repeating groups. Broken by `product_name`, `category`, `unit_price`, `quantity` in the 6 multi-value rows (you can't SUM `'2 | 1'`). Fix: `staging.sales_1nf`, one row per product per order (split with `unnest`), price and quantity become real numbers. Key: `(org_id, order_id, product_name)`.

**2NF (0003)** Rule: every non-key column depends on the WHOLE key. Broken: `order_date` and customer columns depend on `order_id` only; `category` and price depend on the product only. Fix: `orders` (key org_id+order_id), `products` (key org_id+product_id), `order_items` (key org_id+order_id+product_id, with `quantity` and `unit_price`). When one fact had two values, the latest sale wins.

**3NF (0004)** Rule: no column depends on another non-key column. Broken: in `orders`, `customer_name` and `customer_city` depend on `customer_email`, not on the order; `products.category` is a typed name ("Grocery" / "Groceries"). Fix: `customers` (UNIQUE org_id+email) and `categories` (UNIQUE org_id+name); `orders.customer_id` and `products.category_id` point to them; old text columns dropped. Customer name and city come from their latest order (Ayesha → Hyderabad).

**Copy on purpose:** `order_items.unit_price` repeats the price. That breaks 3NF on purpose: rice was 1450, became 1590 in June. `products.list_price` = 1590 today, but old orders must keep 1450, or old invoices and revenue would change.

Constraints: NOT NULL everywhere, CHECK (`quantity > 0`, `unit_price >= 0`, `list_price >= 0`, email has `@`), UNIQUE (email per company, product and category name per company), and foreign keys that include `org_id`.

## ER diagram
```mermaid
erDiagram
  categories ||--o{ products : "has"
  customers ||--o{ orders : "places"
  orders ||--|{ order_items : "contains"
  products ||--o{ order_items : "sold as"
  categories {
    text org_id PK
    int category_id PK
    text name
  }
  products {
    text org_id PK
    int product_id PK
    text name
    numeric list_price
    int category_id FK
  }
  customers {
    text org_id PK
    int customer_id PK
    text name
    text email
    text city
  }
  orders {
    text org_id PK
    text order_id PK
    date order_date
    int customer_id FK
  }
  order_items {
    text org_id PK
    text order_id PK
    int product_id PK
    int quantity
    numeric unit_price
  }
```

## Proof (tests)
- 65 tests in 8 files, all passing on Neon (65/65, one clean run), against a REAL Postgres database that each test run creates and drops (no mock).
- Totals checked against a sum worked out by hand in JavaScript from the flat spreadsheet.
- Isolation: an empty company sees no rows; two companies see their own numbers; extra `orgId` fields are ignored; forged company in token → 403; a test checks every query in `sales.ts` and `designs.ts` has `org_id = $1`.
- Constraints: a line pointing at a product the company doesn't have fails (foreign key); quantity 0, negative price, NULL city, duplicate email fail.

## Decisions
- Neon project with branches `step-05` (deployed) and `step-05-dev` (experiments). Tests make a temporary database inside the dev branch instead of a new branch, to save the 10-branch limit.
- `DATABASE_URL` is a Wrangler secret for now; step 6 moves to Hyperdrive. Row-level security also comes in step 6; for now every query filters by `org_id`.

## What I changed or refused
- Neon branch limit: instead of making a new branch for tests, the test run makes its own temporary database inside step-05-dev and drops it at the end.
- I picked Neon project region Singapore and made branches that never expire (the default auto-delete after 1 day would have deleted my dev branch).
- Row-level security is left for step 6; for now every query filters `org_id = $1` and runs in a READ ONLY transaction.
- I refused to let any tool take SQL, a company or a user as input.

## Manual checks
- Claude: schema, November top customer (Ayesha Traders, 10,950), top 5 products, and the two-cities question all used the server's tools (`claude.png`).
- ChatGPT (second account, its own company with its own copy of the data): schema and the same November answer (`chatgpt.png`).
- Not verified: pooled Neon connection string; the connector role is still `neondb_owner` (step 6 adds a separate role and row-level security).

## Reflection
- Learned: ek hi fact ek hi jagah rakhni chahiye (normal forms), aur har row par org_id aur key mein org_id company ko alag rakhta hai.
- Hard: Neon ki branches aur connection strings sahi jagah dalna (pooling OFF, expiry Never), aur tests ka Neon par slow chalna.
- Next: Step 6 ki tayyari mein row-level security aur SQL JOIN/GROUP BY khud likhna seekhna.
