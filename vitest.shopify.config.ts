import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import {
  forgetRazorpay,
  pointAtTestDatabase,
  whyNoStore,
} from "./tests/test-env.ts";

// The only test that calls Shopify. A person runs it: pnpm test does not. It only
// reads, unless the shell of this one run says SHOPIFY_TEST_WRITES=on. It
// needs no database, but the settings of one, as the app reads them all.
pointAtTestDatabase(process.env.TEST_DATABASE ?? "shepley_test");
delete process.env.ANTHROPIC_API_KEY;
forgetRazorpay();
// Never a stand-in, or it would show nothing.
delete process.env.SHOPIFY_API;
const why = whyNoStore(process.env);
if (why) {
  console.error(why);
  process.exit(1);
}

export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/shopify/**/*.test.ts"],
    setupFiles: "tests/no-secrets.ts",
    // Ten customers with 20 orders each make over 200 questions, one by one, and
    // each of the two steps that write is followed for a minute or two.
    testTimeout: 600_000,
  },
});
