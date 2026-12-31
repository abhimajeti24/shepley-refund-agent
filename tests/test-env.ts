import { existsSync } from "node:fs";
import { withDatabase } from "../src/db/url.ts";

/**
 * Loads the settings. Whether pnpm test:shopify may write is no setting: it holds
 * for the one run whose shell says so.
 */
export function fromShell(load: () => void) {
  const said = process.env.SHOPIFY_TEST_WRITES ?? "";
  load();
  process.env.SHOPIFY_TEST_WRITES = said;
}

/** Same server and roles as development, separate database and outbox. Runs before any app code loads. */
export function pointAtTestDatabase(database: string) {
  // CI sets the variables itself.
  fromShell(() => {
    if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  });
  for (const name of [
    "DATABASE_URL",
    "AUTH_DATABASE_URL",
    "DATABASE_URL_OWNER",
  ]) {
    const url = process.env[name];
    if (!url) throw new Error(`${name} is not set. See .env.example.`);
    process.env[name] = withDatabase(url, database);
  }
  process.env.MAIL_TRANSPORT = "file";
  process.env.MAIL_FILE = `.local/outbox-${database}.jsonl`;
  // No test may spend money. Set, not deleted: the server of the browser tests
  // reads .env.local by itself, for what is not set.
  process.env.LIVE_MODEL = "off";
}

const forget = (prefix: string) => {
  for (const name of Object.keys(process.env))
    if (name.startsWith(prefix)) delete process.env[name];
};
/** Only pnpm test:razorpay may reach Razorpay: no other test has a key for it. */
export const forgetRazorpay = () => forget("RAZORPAY_");
/** No test here has an app of a real store. */
export const forgetShopify = () => forget("SHOPIFY_");

/**
 * Why pnpm test:shopify asks nothing, and what to do about it. It names no
 * store. Null when it may ask the first thing: whether the store is a development
 * store.
 */
export function whyNoStore(settings: NodeJS.ProcessEnv): string | null {
  const names = ["SHOPIFY_TEST_STORE", "SHOPIFY_APPS", "SHOPIFY_TOKEN_KEY"];
  const missing = names.find((name) => !settings[name]);
  if (missing)
    return `${missing} is not set. Set it in .env.local, as .env.example says.`;
  let apps: unknown;
  try {
    apps = JSON.parse(settings.SHOPIFY_APPS as string);
  } catch {}
  if (!apps || typeof apps !== "object")
    return "SHOPIFY_APPS can't be read. Write it on one line, in the form that .env.example shows.";
  return Object.hasOwn(apps, settings.SHOPIFY_TEST_STORE as string)
    ? null
    : "SHOPIFY_TEST_STORE is not one of the stores in SHOPIFY_APPS. Write the same address in both, in small letters and without https://.";
}
