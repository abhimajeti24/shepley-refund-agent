import { fileURLToPath } from "node:url";
import { workflow } from "@workflow/vitest";
import { defineConfig } from "vitest/config";
import {
  forgetRazorpay,
  forgetShopify,
  pointAtTestDatabase,
} from "./tests/test-env.ts";

// Durable runs, in-process. vitest.config.ts runs everything else.
pointAtTestDatabase(process.env.TEST_DATABASE ?? "shepley_test");
// No test may spend money: the runs play back recorded answers.
delete process.env.ANTHROPIC_API_KEY;
forgetRazorpay();
forgetShopify();

export default defineConfig({
  plugins: [workflow()],
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/flows/**/*.test.ts"],
    globalSetup: "tests/global-setup.ts",
    setupFiles: "tests/no-secrets.ts",
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
