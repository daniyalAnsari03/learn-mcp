// Secrets are not in wrangler.jsonc, so `wrangler types` cannot see them.
// Declare them here (set with `wrangler secret put` or in .dev.vars).
// There is no database secret: the Worker reaches Neon only through the
// HYPERDRIVE binding (declared in wrangler.jsonc).
interface Env {
  BETTER_AUTH_SECRET: string;
  /** Step 16: HMAC key (at least 32 bytes) that seals confirmations (confirm.ts). */
  CONFIRM_STATE_KEY: string;
}
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    CONFIRM_STATE_KEY: string;
  }
}
