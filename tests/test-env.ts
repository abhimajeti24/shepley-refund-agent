import { existsSync } from "node:fs";
import { withDatabase } from "../src/db/url.ts";

/** Same server and roles as development, separate database and outbox. Runs before any app code loads. */
export function pointAtTestDatabase(database: string) {
  // CI sets the variables itself.
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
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
