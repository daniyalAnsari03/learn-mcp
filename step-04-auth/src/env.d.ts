// Secrets are not in wrangler.jsonc, so `wrangler types` cannot see them.
// Declare them here (set with `wrangler secret put` or in .dev.vars).
interface Env {
  BETTER_AUTH_SECRET: string;
}
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
  }
}
