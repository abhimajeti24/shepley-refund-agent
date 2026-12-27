// Who may get a sign-in link without having an account yet. Sends no mail.
//   pnpm invite ADDRESS            invites someone
//   pnpm invite ADDRESS --store example-store.myshopify.com --role admin
//                                  the same, into the workspace of this store.
//                                  It works once, and is deleted when used
//   pnpm invite --remove ADDRESS   takes it back
//   pnpm invite                    lists every invitation there is
// Reads .env.local unless AUTH_DATABASE_URL is already set.
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type pg from "pg";
import { z } from "zod";
import { ROLES } from "../src/auth/roles.ts";
import { withClient } from "../src/db/setup.ts";
import { isWhole } from "../src/db/url.ts";
import { logError } from "../src/lib/log.ts";

/** The store someone is invited for, and as what. Neither for the site alone. */
type For = { store: string | null; role: string | null };

async function run() {
  const { values, positionals } = parseArgs({
    options: {
      remove: { type: "boolean" },
      store: { type: "string" },
      role: { type: "string" },
    },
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
  const wanted = readStore(values.store, values.role);
  if (wanted.store && (!email || values.remove))
    throw new Error("--store and --role are only for inviting an address.");

  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const connectionString = process.env.AUTH_DATABASE_URL;
  if (!connectionString)
    throw new Error("Set AUTH_DATABASE_URL. See .env.example.");
  if (!isWhole(connectionString))
    throw new Error(
      "AUTH_DATABASE_URL is not a whole address. See .env.example. Nothing was changed.",
    );
  await withClient(connectionString, async (client) => {
    // Before anything is changed: is it the real one, or the one for trying things?
    console.log(`Database: ${client.database} on ${client.host}`);
    if (!email) await list(client);
    else if (values.remove) await remove(client, email);
    else await add(client, email, wanted);
  });
}

function readStore(store?: string, role?: string): For {
  if (store === undefined && role === undefined)
    return { store: null, role: null };
  if (store === undefined || role === undefined)
    throw new Error("Give --store and --role together. Nothing was changed.");
  const address = store.toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/.test(address))
    throw new Error(
      "That is no store. It looks like example-store.myshopify.com. Nothing was changed.",
    );
  if (!ROLES.some((r) => r === role))
    throw new Error(
      `The role is one of ${ROLES.join(", ")}. Nothing was changed.`,
    );
  return { store: address, role };
}

const inWords = ({ email, store, role }: For & { email: string }) =>
  store ? `${email}, ${role} of ${store}` : email;

async function add(client: pg.Client, email: string, wanted: For) {
  const { rowCount } = await client.query(
    "insert into auth.invite (email, store, role) values ($1, $2, $3) on conflict do nothing",
    [email, wanted.store, wanted.role],
  );
  let held = wanted;
  if (rowCount) {
    console.log(`Invited: ${inWords({ email, ...wanted })}`);
    console.log(
      "No mail was sent. They can ask for a link on the sign-in page.",
    );
  } else {
    const { rows } = await client.query<For>(
      "select store, role from auth.invite where email = $1",
      [email],
    );
    [held] = rows;
    console.log(`Invited before: ${inWords({ email, ...held })}`);
    if (held.store !== wanted.store || held.role !== wanted.role)
      console.log(
        "That invitation stays as it was. To change it, remove it first.",
      );
  }
  if (held.store) await warn(client, email, held.store);
}

/** What keeps an invitation for a store from doing what it is for. */
async function warn(client: pg.Client, email: string, store: string) {
  const { rows } = await client.query<{ admin: boolean; settled: boolean }>(
    `select
       exists(select from auth.invite where store = $1 and role = 'admin')
         or exists(select from stores s
           join auth.member m on m.organization_id = s.workspace_id
           where s.address = $1 and m.role = 'admin') as admin,
       exists(select from auth.member m join auth."user" u on u.id = m.user_id
         where u.email = $2) as settled`,
    [store, email],
  );
  const [{ admin, settled }] = rows;
  if (!admin)
    console.log(
      "This store has no admin yet, and only an admin can connect it. Invite one too.",
    );
  if (settled)
    console.log(
      "They have a workspace already. This invitation does nothing as long as they are in it. Deleting their account deletes the invitation too.",
    );
}

async function remove(client: pg.Client, email: string) {
  const { rowCount } = await client.query(
    "delete from auth.invite where email = $1",
    [email],
  );
  console.log(
    rowCount ? `No longer invited: ${email}` : `No invitation for ${email}`,
  );
  const { rows } = await client.query<For>(
    `select s.address as store, m.role from auth."user" u
     left join auth.member m on m.user_id = u.id
     left join stores s on s.workspace_id = m.organization_id
     where u.email = $1 and not u.guest`,
    [email],
  );
  if (!rows.length) return;
  console.log("They have an account, and it stays. They can still get a link.");
  const [{ store, role }] = rows;
  if (store)
    console.log(
      `They are ${role} in the workspace of ${store}. Removing the invitation does not take that away.`,
    );
}

async function list(client: pg.Client) {
  const { rows } = await client.query<For & { email: string }>(
    "select email, store, role from auth.invite order by email",
  );
  console.log(rows.map(inWords).join("\n") || "Nobody is invited.");
}

// One line that says why, instead of the whole error and where it came from.
await run().catch((e) => {
  logError("invite", e);
  process.exitCode = 1;
});
