import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using our
// wrangler.jsonc, so the test hits the same Worker that we deploy.
export default defineConfig(async () => {
  // The same SQL files that `wrangler d1 migrations apply` uses in production.
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // A throwaway secret for tests only. The real one is a Wrangler secret.
          bindings: { BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789", TEST_MIGRATIONS: migrations },
        },
      }),
    ],
    test: {
      setupFiles: ["./test/apply-migrations.ts"],
      // The first request starts workerd and loads the bundle, which can take a
      // few seconds on Windows, so allow more than the 5 s default.
      testTimeout: 30_000,
    },
  };
});
