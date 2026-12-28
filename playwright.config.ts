import { createHash } from "node:crypto";
import { defineConfig, devices } from "@playwright/test";
import { madeUpApps } from "./e2e/shopify-stand-in.ts";
import { pointAtTestDatabase } from "./tests/test-env.ts";

pointAtTestDatabase("shepley_e2e");
const origin = "http://localhost:3100"; // not 3000, so a running dev server is left alone
process.env.BETTER_AUTH_URL = origin;
// Made up, and set instead of deleted: the server reads .env.local by itself for
// what is not set. So no browser test can reach Razorpay or Shopify.
Object.assign(process.env, {
  RAZORPAY_API: "http://localhost:3101",
  RAZORPAY_KEY_ID: "rzp_test_made_up",
  RAZORPAY_KEY_SECRET: "made-up-for-browser-tests",
  RAZORPAY_WEBHOOK_SECRET: "made-up-for-browser-tests-and-long-enough",
  RAZORPAY_TEAM_PLAN: "plan_made_up",
  SHOPIFY_API: "http://localhost:3102",
  SHOPIFY_APPS: JSON.stringify(madeUpApps(60)),
  SHOPIFY_TOKEN_KEY: "5a".repeat(32),
  // The pair that e2e/review.spec.ts types.
  REVIEW_LOGIN: createHash("sha256")
    .update("shepley-review:made-up-for-browser-tests")
    .digest("hex"),
});

// Browser tests run against the real build: development mode needs a looser
// Content Security Policy, so it would not show what visitors get.
export default defineConfig({
  testDir: "e2e",
  outputDir: ".local/e2e",
  globalSetup: "./tests/global-setup.ts",
  fullyParallel: true,
  workers: 4,
  forbidOnly: Boolean(process.env.CI),
  timeout: 60_000,
  expect: { timeout: 10_000 },
  reporter: process.env.CI
    ? [["list"], ["html", { open: "never", outputFolder: ".local/report" }]]
    : "list",
  use: {
    baseURL: origin,
    actionTimeout: 10_000,
    trace: "retain-on-failure",
  },
  projects: [
    { name: "account", testMatch: "account.setup.ts" },
    {
      name: "chromium",
      use: devices["Desktop Chrome"],
      dependencies: ["account"],
      testIgnore: "speed.spec.ts",
    },
    // Alone and last: tests beside it would take the processor it measures.
    {
      name: "speed",
      testMatch: "speed.spec.ts",
      use: devices["Desktop Chrome"],
      dependencies: ["chromium"],
      workers: 1,
    },
  ],
  webServer: [
    ...["razorpay", "shopify"].map((name) => ({
      command: `node --experimental-strip-types --no-warnings e2e/${name}-stand-in.ts`,
      url: process.env[`${name.toUpperCase()}_API`],
      stderr: "pipe" as const,
    })),
    {
      command: "pnpm build && pnpm start --port 3100",
      url: `${origin}/api/health`,
      timeout: 180_000,
      stdout: "ignore",
      stderr: "pipe",
    },
  ],
});
