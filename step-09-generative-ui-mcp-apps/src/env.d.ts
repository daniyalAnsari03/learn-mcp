// Secrets are not in wrangler.jsonc, so `wrangler types` cannot see them.
// Declare them here (set with `wrangler secret put` or in .dev.vars).
// There is no database secret: the Worker reaches Neon only through the
// HYPERDRIVE binding (declared in wrangler.jsonc).
interface Env {
  BETTER_AUTH_SECRET: string;
}
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
  }
}
