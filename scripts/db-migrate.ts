// Creates the two database roles and brings the database up to date.
// Safe to run again. Reads .env.local unless the variables are already set.
import { existsSync } from "node:fs";
import { ensureRoles, runMigrations } from "../src/db/setup.ts";
import { databaseOf, isWhole, passwordOf } from "../src/db/url.ts";
import { logError } from "../src/lib/log.ts";

async function run() {
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { DATABASE_URL, AUTH_DATABASE_URL, DATABASE_URL_OWNER } = process.env;
  if (!DATABASE_URL || !AUTH_DATABASE_URL || !DATABASE_URL_OWNER)
    throw new Error(
      "Set DATABASE_URL, AUTH_DATABASE_URL and DATABASE_URL_OWNER. See .env.example.",
    );
  const urls = { DATABASE_URL, AUTH_DATABASE_URL, DATABASE_URL_OWNER };
  const broken = Object.entries(urls).filter(([, url]) => !isWhole(url));
  if (broken.length)
    throw new Error(
      `Not a whole address: ${broken.map(([name]) => name).join(", ")}. See .env.example. Nothing was changed.`,
    );

  // .env.local fills in whatever is not set, so setting one or two of these by
  // hand would change the passwords on one server and the tables on another.
  if (new Set(Object.values(urls).map(databaseOf)).size > 1)
    throw new Error(
      "DATABASE_URL, AUTH_DATABASE_URL and DATABASE_URL_OWNER point at different databases. Set all three.",
    );

  await ensureRoles(DATABASE_URL_OWNER, {
    app: passwordOf(DATABASE_URL),
    auth: passwordOf(AUTH_DATABASE_URL),
  });
  await runMigrations(DATABASE_URL_OWNER);
  console.log(
    `Database ready: ${new URL(DATABASE_URL_OWNER).pathname.slice(1)}`,
  );
}

// One line that says why. Node would print the whole error, with the statement
// or the row that it is about.
await run().catch((e) => {
  logError("db:migrate", e);
  process.exitCode = 1;
});
