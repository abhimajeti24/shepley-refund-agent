import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
import { withDatabase } from "./src/db/url.ts";

// CI sets the variables itself.
if (existsSync(".env.local")) process.loadEnvFile(".env.local");

// Same server and roles as development, separate database.
// Two test runs at once need different names: TEST_DATABASE=shepley_test_b pnpm test
const database = process.env.TEST_DATABASE ?? "shepley_test";
for (const name of [
  "DATABASE_URL",
  "AUTH_DATABASE_URL",
  "DATABASE_URL_OWNER",
]) {
  const url = process.env[name];
  if (!url) throw new Error(`${name} is not set. See .env.example.`);
  process.env[name] = withDatabase(url, database);
}

process.env.MAIL_FILE = `.local/outbox-${database}.jsonl`;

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
