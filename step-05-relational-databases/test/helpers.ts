import { expect } from "vitest";
import { env, exports } from "cloudflare:workers";
import { createAuth, mcpResource } from "../src/auth";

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
        scope: "mcp:tools",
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

export async function callTool(user: TestUser, name: string, args: Record<string, unknown> = {}) {
  const r = await rpcRaw("tools/call", { name, arguments: args }, user.token, name);
  expect(r.status).toBe(200);
  return r.body;
}

/** Runs `work` with a real Postgres connection to this test run's own database. */
export async function withDb<T>(work: (db: import("pg").Client) => Promise<T>): Promise<T> {
  const { default: pg } = await import("pg");
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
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
