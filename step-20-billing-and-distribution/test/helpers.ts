import { expect } from "vitest";
import { env, exports } from "cloudflare:workers";
import { createAuth, mcpResource } from "../src/auth";
import { CONFIRM_META } from "../src/confirm";

export const BASE = env.BETTER_AUTH_URL; // the deployed URL, also used by tests
export const META = {
  "io.modelcontextprotocol/protocolVersion": "2026-07-28",
  "io.modelcontextprotocol/clientInfo": { name: "vitest", version: "1.0.0" },
  "io.modelcontextprotocol/clientCapabilities": {},
};

export type TestUser = { id: string; orgId: string; token: string };

let counter = 0;

/**
 * Creates a real user (a personal company is created for them, like a first
 * sign-in) and mints a real access token: signed with the server's own key,
 * for our resource, carrying the company in the org_id claim. The /mcp route
 * verifies the signature, issuer, audience and expiry exactly as in production.
 */
export async function newUser(label: string): Promise<TestUser> {
  const auth = createAuth(env);
  const email = `${label}-${++counter}-${crypto.randomUUID().slice(0, 6)}@example.com`;
  const { user } = await auth.api.signUpEmail({ body: { name: label, email, password: "correct-horse-battery" } });
  const row = await env.AUTH_DB.prepare("SELECT organizationId FROM member WHERE userId = ?1").bind(user.id).first<{ organizationId: string }>();
  return { id: user.id, orgId: row!.organizationId, token: await tokenFor(user.id, row!.organizationId) };
}

/** A signed token for any user/company pair, e.g. to test a forged company. */
export async function tokenFor(userId: string, orgId: string, overrides: Record<string, unknown> = {}): Promise<string> {
  const auth = createAuth(env);
  const now = Math.floor(Date.now() / 1000);
  const { token } = await (auth.api as unknown as {
    signJWT(args: { body: { payload: Record<string, unknown> } }): Promise<{ token: string }>;
  }).signJWT({
    body: {
      payload: {
        iss: `${BASE}/api/auth`, // the issuer is the auth base URL
        aud: mcpResource(env),
        sub: userId,
        azp: "test-client",
        org_id: orgId,
        // Step 16: the scopes a real client gets (scopes.ts). Override to test a narrower token.
        scope: "mcp:tools stockroom:read stockroom:write",
        iat: now,
        exp: now + 600,
        ...overrides,
      },
    },
  });
  return token;
}

type Reply = {
  result?: { content?: { text: string }[]; structuredContent?: any; isError?: boolean; [k: string]: any };
  error?: { code: number; message: string };
};

/** Sends one JSON-RPC request to /mcp with a bearer token; returns status and parsed body. */
export async function rpcRaw(method: string, params: Record<string, unknown>, token: string | null, name?: string) {
  const headers: Record<string, string> = {
    // A direct in-runtime fetch sends no Host header, and the handler rejects
    // requests without one (DNS-rebinding protection).
    Host: new URL(BASE).host,
    "Content-Type": "application/json",
    Accept: "application/json, text/event-stream",
    "MCP-Protocol-Version": "2026-07-28",
    "Mcp-Method": method,
  };
  const mcpName = name ?? (typeof params.uri === "string" ? params.uri : undefined);
  if (mcpName) headers["Mcp-Name"] = mcpName;
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await exports.default.fetch(`${BASE}/mcp`, {
    method: "POST",
    headers,
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: META } }),
  });
  const text = await response.text();
  let body: Reply = {};
  try {
    body = JSON.parse(text) as Reply;
  } catch {
    /* not JSON (for example an empty 401 body) */
  }
  return { status: response.status, headers: response.headers, body };
}

/**
 * Calls a tool. Step 16: if the tool asks for confirmation through the
 * two-call fallback (the tests' client declares no elicitation), this helper
 * plays the PERSON: it sends the token back with the word to type, like a user
 * who read the summary and agreed. The confirmation itself is tested on its
 * own in test/security.test.ts; elsewhere tests check what the tool does.
 * Pass { confirm: false } to see the first answer.
 */
export async function callTool(user: TestUser, name: string, args: Record<string, unknown> = {}, opts: { confirm?: boolean } = {}) {
  const r = await rpcRaw("tools/call", { name, arguments: args }, user.token, name);
  expect(r.status).toBe(200);
  const ask = r.body.result?._meta?.[CONFIRM_META] as { confirmation_token: string; confirm_word: string } | undefined;
  if (!ask || opts.confirm === false) return r.body;
  const second = await rpcRaw("tools/call", { name, arguments: { ...args, confirmation_token: ask.confirmation_token, confirm_text: ask.confirm_word } }, user.token, name);
  expect(second.status).toBe(200);
  return second.body;
}

/** Runs `work` as the OWNER (neondb_owner, BYPASSRLS) on this test run's own database: seeding and setup only. Tools never use it. */
export async function withDb<T>(work: (db: import("pg").Client) => Promise<T>, which: "shared" | "dedicated" = "shared"): Promise<T> {
  const { default: pg } = await import("pg");
  const urls = env as unknown as { TEST_OWNER_DATABASE_URL: string; TEST_DEDICATED_OWNER_DATABASE_URL: string };
  const client = new pg.Client({ connectionString: which === "shared" ? urls.TEST_OWNER_DATABASE_URL : urls.TEST_DEDICATED_OWNER_DATABASE_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** A new user whose company has a copy of the demo sales data. */
export async function newUserWithSales(label: string): Promise<TestUser> {
  const user = await newUser(label);
  const { copyDemoSales } = await import("../src/seed");
  await withDb((db) => copyDemoSales(db, user.orgId));
  return user;
}

/** The flat spreadsheet worked out by hand in JavaScript (split the " | " cells), to check the SQL against. */
export async function flatLinesByHand(orgId: string) {
  const rows = await withDb(
    async (db) =>
      (await db.query("SELECT order_id, order_date::text AS order_date, customer_email, product_name, unit_price, quantity FROM staging.flat_sales WHERE org_id = $1", [orgId]))
        .rows as { order_id: string; order_date: string; customer_email: string; product_name: string; unit_price: string; quantity: string }[],
  );
  return rows.flatMap((r) => {
    const names = r.product_name.split("|").map((s) => s.trim());
    const prices = r.unit_price.split("|").map(Number);
    const qtys = r.quantity.split("|").map(Number);
    return names.map((name, i) => ({ order: r.order_id, date: r.order_date, email: r.customer_email, product: name, amount: prices[i]! * qtys[i]!, qty: qtys[i]! }));
  });
}

/** Test-only bindings set in vitest.config.ts. The Worker code never reads them. */
export const testEnv = env as unknown as {
  TEST_OWNER_DATABASE_URL: string;
  TEST_APP_DATABASE_URL: string;
  TEST_APP_ROLE: string;
  TEST_DEDICATED_OWNER_DATABASE_URL: string;
};

/** Runs `work` on a connection as the run's least-privilege role (same as the Worker's HYPERDRIVE), with NO company set. */
export async function withAppDb<T>(work: (db: import("pg").Client) => Promise<T>): Promise<T> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: testEnv.TEST_APP_DATABASE_URL });
  client.on("error", () => {});
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Owner writes for ONE company, the way src/seed.ts does them: the company set for one transaction. */
export async function ownerWriteAs(orgId: string, statements: [string, unknown[]][], which: "shared" | "dedicated" = "shared"): Promise<void> {
  await withDb(async (db) => {
    await db.query("BEGIN");
    try {
      await db.query("SELECT set_config('app.tenant_id', $1, true)", [orgId]);
      for (const [sql, params] of statements) await db.query(sql, params);
      await db.query("COMMIT");
    } catch (error) {
      await db.query("ROLLBACK");
      throw error;
    }
  }, which);
}

/**
 * A new user whose company is on the DEDICATED tier: its tenants row (in the
 * shared database) points at HYPERDRIVE_TENANT_ENTERPRISE, and its copy of the
 * demo sales lives ONLY in the dedicated database. Set before the first /mcp
 * call, so the 60-second tier cache never holds "shared" for it.
 */
export async function newDedicatedUserWithSales(label: string): Promise<TestUser> {
  const user = await newUser(label);
  await ownerWriteAs(user.orgId, [["INSERT INTO tenants (org_id, tier, database_binding) VALUES ($1, 'dedicated', 'HYPERDRIVE_TENANT_ENTERPRISE')", [user.orgId]]]);
  const { copyDemoSales } = await import("../src/seed");
  await withDb((db) => copyDemoSales(db, user.orgId), "dedicated");
  return user;
}
