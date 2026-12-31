import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";
import {
  forgetRazorpay,
  forgetShopify,
  pointAtTestDatabase,
} from "./tests/test-env.ts";

// Two test runs at once need different names: TEST_DATABASE=shepley_test_b pnpm test
pointAtTestDatabase(process.env.TEST_DATABASE ?? "shepley_test");
// No test may spend money. Only pnpm eval talks to a real model.
delete process.env.ANTHROPIC_API_KEY;
forgetRazorpay();
forgetShopify();

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // Durable runs need the workflow plugin: vitest.flow.config.ts runs them.
    // tests/razorpay and tests/shopify call the real ones: pnpm test:razorpay
    // and pnpm test:shopify run them.
    exclude: [
      ...configDefaults.exclude,
      "tests/flows/**",
      "tests/razorpay/**",
      "tests/shopify/**",
    ],
    globalSetup: "tests/global-setup.ts",
    setupFiles: "tests/no-secrets.ts",
    testTimeout: 20_000,
    // Some files drop a database of their own at the end. Postgres first writes
    // out all it holds, of every database, which takes 20 seconds on a busy disk.
    hookTimeout: 60_000,
  },
});
