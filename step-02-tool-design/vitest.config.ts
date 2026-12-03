import { cloudflareTest } from "@cloudflare/vitest-plugin";
import { defineConfig } from "vitest/config";

// Runs the tests inside the real Workers runtime (workerd), using our
// wrangler.jsonc, so the test hits the same Worker that we deploy.
export default defineConfig({
  plugins: [cloudflareTest({ wrangler: { configPath: "./wrangler.jsonc" } })],
  // The first request starts workerd and loads the bundle, which can take a
  // few seconds on Windows, so allow more than the 5 s default.
  test: { testTimeout: 30_000 },
});
