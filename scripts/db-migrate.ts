// Creates the two database roles and brings the database up to date.
// Safe to run again. Reads .env.local unless the variables are already set.
import { existsSync } from "node:fs";
import { ensureRoles, runMigrations } from "../src/db/setup.ts";
import { passwordOf } from "../src/db/url.ts";

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const { DATABASE_URL, AUTH_DATABASE_URL, DATABASE_URL_OWNER } = process.env;
if (!DATABASE_URL || !AUTH_DATABASE_URL || !DATABASE_URL_OWNER)
  throw new Error(
    "Set DATABASE_URL, AUTH_DATABASE_URL and DATABASE_URL_OWNER. See .env.example.",
  );

await ensureRoles(DATABASE_URL_OWNER, {
  app: passwordOf(DATABASE_URL),
  auth: passwordOf(AUTH_DATABASE_URL),
});
await runMigrations(DATABASE_URL_OWNER);
console.log(`Database ready: ${new URL(DATABASE_URL_OWNER).pathname.slice(1)}`);
