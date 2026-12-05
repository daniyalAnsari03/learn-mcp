import { builtinModules } from "node:module";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { createTestDatabase } from "./test/db-setup.ts";

// Runs the tests inside the real Workers runtime (workerd), using our
// wrangler.jsonc, so the test hits the same Worker that we deploy.
export default defineConfig(async () => {
  // The same SQL files that `wrangler d1 migrations apply` uses in production.
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  // A fresh Postgres database for this run, with db/migrations applied.
  const database = await createTestDatabase();
  // test/global-teardown.ts drops it when the run ends.
  process.env.LEARN_MCP_TEST_DB_URL = database.url;
  return {
    plugins: [
      cloudflareTest({
        wrangler: { configPath: "./wrangler.jsonc" },
        miniflare: {
          // Throwaway values for tests only. The real ones are Wrangler secrets.
          bindings: {
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
            DATABASE_URL: database.url,
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      globalSetup: ["./test/global-teardown.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
      // The first request starts workerd and loads the bundle, which can take a
      // few seconds on Windows, and Neon may need a moment to wake up.
      testTimeout: 90_000,
      // One test file at a time: the test database is on Neon (Singapore), and
      // several files opening connections at once timed out on a home line.
      fileParallelism: false,
      // pg is CommonJS split over many files. The Workers test runtime cannot
      // load those files one by one from a path with spaces ("M Ghous Ali"),
      // so Vite bundles pg into one module first.
      // Node built-ins (net, events, ...) stay outside the bundle: workerd provides them.
      deps: {
        optimizer: {
          ssr: {
            enabled: true,
            include: ["pg"],
            rolldownOptions: { external: [...builtinModules, ...builtinModules.map((m) => `node:${m}`)] },
          },
        },
      },
    },
  };
});
