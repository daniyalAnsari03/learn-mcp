// Secrets are not in wrangler.jsonc, so `wrangler types` cannot see them.
// Declare them here (set with `wrangler secret put` or in .dev.vars).
interface Env {
  BETTER_AUTH_SECRET: string;
  /** Neon Postgres connection string for this step's branch. */
  DATABASE_URL: string;
}
declare namespace Cloudflare {
  interface Env {
    BETTER_AUTH_SECRET: string;
    DATABASE_URL: string;
  }
}
