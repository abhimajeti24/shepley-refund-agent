// Deletes the words of one customer of a store now, when the shop asks for it.
// Without it they go 90 days after the end of each case, see `isDue`.
//   pnpm forget --store example-store.myshopify.com --customer mara@example.com
// It takes the cases that came from that address, and every other case of the
// same customer. An open case stops it: the shop has to finish that one first.
// It deletes for good, and never says whom: whatever it prints can stay in a log.
// Reads .env.local unless DATABASE_URL_OWNER is already set: only the owner of
// the tables may call `blank_now`.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import type pg from "pg";
import { z } from "zod";
import { withClient } from "../src/db/setup.ts";
import { isWhole } from "../src/db/url.ts";
import { logKind } from "../src/lib/log.ts";

const count = (n: number, one: string, more = `${one}s`) =>
  `${n} ${n === 1 ? one : more}`;
const inUse = () =>
  new Error("A row is in use. Try again in a minute. Nothing was changed.");

/** What was typed. Never repeated, as it has the customer's address in it. */
function typed() {
  const wrong = new Error(
    "Type pnpm forget --store example-store.myshopify.com --customer mara@example.com, with the whole address of each. Nothing was changed.",
  );
  let values: { store?: string[]; customer?: string[] };
  try {
    ({ values } = parseArgs({
      // Two of one kind are refused. By itself the last would count.
      options: {
        store: { type: "string", multiple: true },
        customer: { type: "string", multiple: true },
      },
    }));
  } catch {
    throw wrong;
  }
  const { store = [], customer = [] } = values;
  // The browser's rule for an address, which is the wider one: whatever a ticket
  // could be opened with can be typed here.
  const email = z.email({ pattern: z.regexes.html5Email }).max(254);
  if (
    store.length !== 1 ||
    customer.length !== 1 ||
    !/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/i.test(store[0]) ||
    !email.safeParse(customer[0]).success
  )
    throw wrong;
  return { store: store[0].toLowerCase(), customer: customer[0] };
}

/**
 * Who has this address, and the cases that are not blanked yet. An address can
 * have passed to somebody else. Then it is whoever had it when we last copied
 * them, and that can be both: nobody can tell from here. Of somebody whom we know
 * under another address by now it is only the cases that came from this one.
 */
async function theirs(client: pg.Client, shop: string, email: string) {
  const { rows: today } = await client.query<{ id: string }>(
    `select id from shop_customers
     where workspace_id = $1 and lower(email) = lower($2) order by id`,
    [shop, email],
  );
  const customers = today.length
    ? today
    : (
        await client.query<{ id: string }>(
          `select distinct customer_id id from cases
           where workspace_id = $1 and lower(from_email) = lower($2)
             and customer_id is not null order by 1`,
          [shop, email],
        )
      ).rows;
  const ids = customers.map((c) => c.id);
  const { rows: cases } = await client.query<{
    id: string;
    state: string;
    run: string | null;
  }>(
    `select id, state, run_id run from cases
     where workspace_id = $1 and blanked_at is null
       and (lower(from_email) = lower($2) or customer_id = any ($3))
     order by id`,
    [shop, email, ids],
  );
  return { ids, cases };
}

/** Whether what was done was sent to be stored. If the line breaks then, nobody knows. */
let storing = false;

/** All of it or nothing, as it is one transaction. Prints what it did. */
async function forget(client: pg.Client, store: string, email: string) {
  await client.query("begin");
  // As long as a booking waits: a server that hangs can hold a row.
  await client.query("set local lock_timeout = '5s'");
  const {
    rows: [found],
  } = await client.query<{ shop: string }>(
    "select workspace_id shop from stores where address = $1",
    [store],
  );
  if (!found)
    throw new Error("No store has that address. Nothing was changed.");
  const { shop } = found;
  await client.query("select set_config('app.workspace_id', $1, true)", [shop]);

  // Whoever works on one of them is waited for. In the order that `blank_case`
  // has: the case, then its customer.
  const before = await theirs(client, shop, email);
  await client.query(
    `select from cases where workspace_id = $1 and id = any ($2)
     order by id for update`,
    [shop, before.cases.map((c) => c.id)],
  );
  await client.query(
    `select from shop_customers where workspace_id = $1 and id = any ($2)
     order by id for update`,
    [shop, before.ids],
  );
  const { ids, cases } = await theirs(client, shop, email);
  /** What the shop has to hear of what stays. */
  const stays: string[] = [];
  const same = (a: string[], b: string[]) => a.join() === b.join();
  // One that came meanwhile is not locked.
  if (
    !same(ids, before.ids) ||
    !same(
      cases.map((c) => c.id),
      before.cases.map((c) => c.id),
    )
  )
    throw inUse();

  const { rows: people } = await client.query(
    `select from auth.member m join auth."user" u on u.id = m.user_id
       where m.organization_id = $1 and lower(u.email) = lower($2)
     union all
     select from auth.former
       where organization_id = $1 and lower(email) = lower($2)`,
    [shop, email],
  );
  if (people.length)
    stays.push(
      "This is also the address of somebody who works or worked in this store. What is kept of them as that was not touched.",
    );

  if (!cases.length && !ids.length) {
    // Nobody is found by an address that was deleted. So nothing here says whose
    // answers these are, or whether there ever was such a customer.
    const { rows: answers } = await client.query(
      `select from answers a join cases c
         on c.workspace_id = a.workspace_id and c.id = a.from_case
       where a.workspace_id = $1 and c.blanked_at is not null`,
      [shop],
    );
    if (answers.length)
      stays.unshift(
        `${count(answers.length, "saved answer")} in this store ${answers.length === 1 ? "is" : "are"} from cases whose words were deleted, and can quote a customer.`,
      );
    // By hand, as `logKind` cuts a long line.
    console.error(
      [
        "forget: No case and no customer with that address was found in this store. Whoever was deleted before is not found by it any more. Of them stay their number at Shopify, what was done for them, any answer that was saved, an order that another customer's case rests on, and until the next daily run what the host stored.",
        ...stays,
        "Nothing was changed.",
      ].join(" "),
    );
    process.exitCode = 1;
    return;
  }
  const doubt = cases.filter((c) => c.state === "in_doubt").length;
  // As ENDED in src/daily/due.ts. Whatever is added to the states is open here.
  const open =
    cases.filter((c) => !["closed", "taken_over"].includes(c.state)).length -
    doubt;
  if (open || doubt) {
    const some = [
      open && count(open, "open case"),
      doubt && `${count(doubt, "case")} in doubt`,
    ].filter(Boolean);
    throw new Error(
      `This customer has ${some.join(" and ")}. The shop has to finish them first. Nothing was changed.`,
    );
  }

  // Also from cases that were blanked before: those keep their customer.
  const { rows: answers } = await client.query(
    `select from answers a join cases c
       on c.workspace_id = a.workspace_id and c.id = a.from_case
     where a.workspace_id = $1
       and (lower(c.from_email) = lower($2) or c.customer_id = any ($3))`,
    [shop, email, ids],
  );
  // Nothing in these leads to anybody any more, so they can be this customer's.
  const { rows: nobodys } = await client.query(
    `select from answers a join cases c
       on c.workspace_id = a.workspace_id and c.id = a.from_case
     where a.workspace_id = $1
       and c.blanked_at is not null and c.customer_id is null`,
    [shop],
  );
  if (nobodys.length) {
    const one = nobodys.length === 1;
    stays.unshift(
      `${count(nobodys.length, "saved answer")} in this store ${one ? "is from a case" : "are from cases"} whose words were deleted before and that ${one ? "has" : "have"} no customer. Nobody can tell from here whether ${one ? "it quotes" : "they quote"} this customer.`,
    );
  }
  if (answers.length)
    stays.unshift(
      `${count(answers.length, "saved answer")} from cases of this customer can quote them. No saved answer is ever deleted. The shop sees them on its Answers page.`,
    );
  const named = async () => {
    const { rows } = await client.query<{ id: string }>(
      `select id from shop_customers
       where workspace_id = $1 and (name <> '' or email <> '')`,
      [shop],
    );
    return rows.map((c) => c.id);
  };
  const had = await named();

  // First, so that `blank_now` finds them without a name. By itself it leaves the
  // name of whoever has an order that somebody else's open case rests on.
  await client.query(
    `update shop_customers set name = '', email = '', copied_at = null
     where workspace_id = $1 and id = any ($2)`,
    [shop, ids],
  );
  // And once without a case, for the customer who has none left.
  for (const id of [...cases.map((c) => c.id), null])
    await client.query("select blank_now($1)", [id]);
  // The host keeps what the steps of a run returned, and cannot be asked from
  // here. So this is written down as `runLeft` does it, and for a sweep it looks
  // like one that was tried long ago.
  if (cases.length)
    await client.query(
      `insert into auth.closing (id, hooks, run_ids, tried_at)
       values ($1, $2, $3, now() - interval '2 hours')`,
      [
        randomUUID(),
        JSON.stringify(cases.filter((c) => !c.run).map((c) => `case:${c.id}`)),
        JSON.stringify(cases.flatMap((c) => c.run ?? [])),
      ],
    );
  // `blank_now` takes the name of everybody who has no case left with words in
  // it. That can be who had this address before.
  const kept = new Set(await named());
  const others = had.filter((id) => !kept.has(id) && !ids.includes(id)).length;
  storing = true;
  await client.query("commit");

  const said = [
    `Deleted: the words of ${count(cases.length, "case")}, and the name and address of ${count(ids.length, "customer")}.`,
  ];
  if (others)
    said.push(
      `The name and address of ${count(others, "other customer")} went too, as no case of theirs has words left.`,
    );
  if (cases.length)
    said.push(
      "What the host stored of these cases goes with the next daily run.",
    );
  console.log([...said, ...stays].join(" "));
}

async function run() {
  const { store, customer } = typed();
  if (existsSync(".env.local")) process.loadEnvFile(".env.local");
  const { DATABASE_URL_OWNER } = process.env;
  if (!DATABASE_URL_OWNER)
    throw new Error(
      "Set DATABASE_URL_OWNER. See .env.example. Nothing was changed.",
    );
  if (!isWhole(DATABASE_URL_OWNER))
    throw new Error(
      "DATABASE_URL_OWNER is not a whole address. See .env.example. Nothing was changed.",
    );
  await withClient(DATABASE_URL_OWNER, async (client) => {
    // Before anything is changed: is it the real one, or the one for trying things?
    console.log(`Database: ${client.database} on ${client.host}`);
    await forget(client, store, customer).catch((e) => {
      // Held for too long, or each waited for the other.
      throw ["55P03", "40P01"].includes(e.code) ? inUse() : e;
    });
  });
}

// Why, instead of the whole error and where it came from. And without what it
// quotes: that can be the address. An error that is not ours does not say whether
// anything was changed.
await run().catch((e) => {
  logKind("forget", e);
  if (storing)
    console.error(
      "Nobody can tell from here whether it was done. Run it again to be sure.",
    );
  else if (!String(e?.message).endsWith("Nothing was changed."))
    console.error("Nothing was changed.");
  process.exitCode = 1;
});
