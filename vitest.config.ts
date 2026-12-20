import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { pointAtTestDatabase } from "./tests/test-env.ts";

// Two test runs at once need different names: TEST_DATABASE=shepley_test_b pnpm test
pointAtTestDatabase(process.env.TEST_DATABASE ?? "shepley_test");
// No test may spend money. Only pnpm eval talks to a real model.
delete process.env.ANTHROPIC_API_KEY;

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    globalSetup: "tests/global-setup.ts",
    testTimeout: 20_000,
    hookTimeout: 20_000,
  },
});
