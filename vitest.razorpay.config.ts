import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { forgetShopify, pointAtTestDatabase } from "./tests/test-env.ts";

// The only tests that call Razorpay's test mode. pnpm test does not run them.
pointAtTestDatabase(process.env.TEST_DATABASE ?? "shepley_test");
delete process.env.ANTHROPIC_API_KEY;
forgetShopify();

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/razorpay/**/*.test.ts"],
    globalSetup: "tests/global-setup.ts",
    setupFiles: "tests/no-secrets.ts",
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
