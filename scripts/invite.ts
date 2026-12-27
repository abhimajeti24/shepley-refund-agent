// Who may get a sign-in link without having an account yet. Sends no mail.
//   pnpm invite ADDRESS            invites someone
//   pnpm invite --remove ADDRESS   takes it back
//   pnpm invite                    lists everyone who is invited
// Reads .env.local unless AUTH_DATABASE_URL is already set.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import pg from "pg";
import { z } from "zod";
import { logError } from "../src/lib/log.ts";

/**
 * Name, password, host and database, each in its place. `pg` guesses at an
 * address where one is missing, and may take the password for a part of the
 * host's or the database's name. Those are printed here, and stand in its errors.
 */
function isWhole(address: string) {
  if (!/^postgres(ql)?:\/\//.test(address) || !URL.canParse(address))
    return false;
  const { username, password, hostname, pathname } = new URL(address);
  return !!(username && password && hostname) && /^\/[^/:@]+$/.test(pathname);
}

async function run() {
  const { values, positionals } = parseArgs({
    options: { remove: { type: "boolean" } },
    allowPositionals: true,
  });
  if (positionals.length > 1) throw new Error("Give one address at a time.");
  const typed = positionals[0];
  if (values.remove && typed === undefined)
    throw new Error("Whose invitation? Give an address.");
  // As the sign-in page checks it. Addresses are kept in small letters.
  if (typed !== undefined && !z.email().safeParse(typed).success)
    throw new Error("That is no email address. Nothing was changed.");
  const email = typed?.toLowerCase();

  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const connectionString = process.env.AUTH_DATABASE_URL;
  if (!connectionString)
    throw new Error("Set AUTH_DATABASE_URL. See .env.example.");
  if (!isWhole(connectionString))
    throw new Error(
      "AUTH_DATABASE_URL is not a whole address. See .env.example. Nothing was changed.",
    );
  const client = new pg.Client({ connectionString });
  await client.connect();
  try {
    // Before anything is changed: is it the real one, or the one for trying things?
    console.log(`Database: ${client.database} on ${client.host}`);
    if (!email) await list(client);
    else if (values.remove) await remove(client, email);
    else await add(client, email);
  } finally {
    await client.end();
  }
}

async function add(client: pg.Client, email: string) {
  const { rowCount } = await client.query(
    "insert into auth.invite (email) values ($1) on conflict do nothing",
    [email],
  );
  if (!rowCount) return console.log(`Invited before: ${email}`);
  console.log(`Invited: ${email}`);
  console.log("No mail was sent. They can ask for a link on the sign-in page.");
}

async function remove(client: pg.Client, email: string) {
  const { rowCount } = await client.query(
    "delete from auth.invite where email = $1",
    [email],
  );
  console.log(
    `${rowCount ? "No longer invited" : "Was not invited"}: ${email}`,
  );
  const account = await client.query(
    `select from auth."user" where email = $1 and not guest`,
    [email],
  );
  if (account.rowCount)
    console.log(
      "They have an account, and it stays. They can still get a link.",
    );
}

async function list(client: pg.Client) {
  const { rows } = await client.query<{ email: string }>(
    "select email from auth.invite order by email",
  );
  console.log(rows.map((r) => r.email).join("\n") || "Nobody is invited.");
}

// One line that says why, instead of the whole error and where it came from.
await run().catch((e) => {
  logError("invite", e);
  process.exitCode = 1;
});
