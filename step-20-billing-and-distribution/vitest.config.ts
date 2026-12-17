import { builtinModules } from "node:module";
import path from "node:path";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";
import { createTestDatabase } from "./test/db-setup.ts";
import { fakeInternet } from "./test/fake-internet.ts";

// Runs the tests inside the real Workers runtime (workerd), using our
// cloudflare.config.ts, so the test hits the same Worker that we deploy.
export default defineConfig(async () => {
  // The same SQL files that `cf d1 migrations apply` uses in production.
  const migrations = await readD1Migrations(path.join(import.meta.dirname, "migrations"));
  // A fresh Postgres database for this run, with db/migrations applied and
  // its own least-privilege login role.
  const database = await createTestDatabase();
  // test/global-teardown.ts drops both when the run ends.
  process.env.LEARN_MCP_TEST_DB_URL = database.ownerUrl;
  // The HYPERDRIVE binding, locally, connects straight to this string. It
  // logs in as the run's own NOBYPASSRLS role, like production's stockroom_worker.
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE = database.appUrl;
  // The dedicated tenant's own database, through its own binding (same role).
  process.env.CLOUDFLARE_HYPERDRIVE_LOCAL_CONNECTION_STRING_HYPERDRIVE_TENANT_ENTERPRISE = database.dedicatedAppUrl;
  return {
    plugins: [
      cloudflareTest({
        config: "./cloudflare.config.ts",
        // Never connect to Cloudflare from tests: no network, no login, no AI cost.
        remoteBindings: false,
        miniflare: {
          hyperdrives: { HYPERDRIVE: database.appUrl, HYPERDRIVE_TENANT_ENTERPRISE: database.dedicatedAppUrl },
          // Step 15: the Worker's outgoing fetch() goes through a fake internet
          // for made-up webhook hosts and their DNS (test/fake-internet.ts).
          outboundService: fakeInternet,
          // Throwaway values for tests only. The real ones are Wrangler secrets.
          bindings: {
            // The deterministic test embedder instead of Workers AI.
            EMBEDDER: "test",
            BETTER_AUTH_SECRET: "test-only-secret-not-used-anywhere-else-0123456789",
            // Step 16: the key that seals confirmations (tests only).
            CONFIRM_STATE_KEY: "test-only-confirm-key-0123456789abcdef0123456789",
            // Step 20: Stripe, tests only. Stripe is never called: the tests sign
            // webhooks with this made-up secret. No secret key, so a checkout
            // can never reach Stripe from a test.
            STRIPE_WEBHOOK_SECRET: "whsec_test_only_not_a_real_secret_0123456789",
            STRIPE_SECRET_KEY: "",
            STRIPE_PRICE_PRO: "price_testPro0001",
            STRIPE_PRICE_TEAM: "price_testTeam0001",
            // Tests only: the owner connection (BYPASSRLS) to seed data and
            // to run the query check. The Worker code never reads it.
            TEST_OWNER_DATABASE_URL: database.ownerUrl,
            TEST_APP_DATABASE_URL: database.appUrl,
            TEST_APP_ROLE: database.appRole,
            TEST_DEDICATED_OWNER_DATABASE_URL: database.dedicatedOwnerUrl,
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
      hookTimeout: 120_000,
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
