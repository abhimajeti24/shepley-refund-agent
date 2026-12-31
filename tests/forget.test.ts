import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { broken } from "./helpers/addresses";
import {
  caseOf,
  daysAgo,
  placesOf,
  put,
  rowsIn,
  someone,
  workspaceWith,
} from "./helpers/customer";
import { ownDatabase } from "./helpers/own-database";

// Every run of the script starts a program, and some tests start nine.
vi.setConfig({ testTimeout: 60_000 });

// The script deletes for good. So it gets a database of its own, and works there
// as an owner that may not pass over row-level security, as at a host.
let own: Awaited<ReturnType<typeof ownDatabase>>;
let db: pg.Pool;
let weak: string;
beforeAll(async () => {
  own = await ownDatabase({ weakOwner: true });
  db = new pg.Pool({ connectionString: own.urls.DATABASE_URL_OWNER, max: 3 });
  await db.query(`alter role ${own.role} login password 'made-up'`);
  const url = new URL(own.urls.DATABASE_URL_OWNER);
  url.username = own.role as string;
  url.password = "made-up";
  weak = url.href;
}, 60_000);
afterAll(async () => {
  await db.end();
  await own.drop();
});

/** Runs it without a shell, which would read a `%` for itself. */
const run = (args: string[], url = weak, cwd = ".") =>
  new Promise<{ code: number; out: string; err: string }>((done) =>
    execFile(
      process.execPath,
      [
        "--experimental-strip-types",
        "--no-warnings",
        resolve("scripts/forget.ts"),
        ...args,
      ],
      { cwd, env: { ...process.env, DATABASE_URL_OWNER: url } },
      (e, out, err) =>
        done({
          code: e ? Number(e.code) : 0,
          out: out.trim(),
          err: err.trim(),
        }),
    ),
  );
const forget = async (store: string, customer: string, url?: string) => {
  const said = await run(["--store", store, "--customer", customer], url);
  expect((said.out + said.err).toLowerCase()).not.toContain(
    customer.toLowerCase(),
  );
  return said;
};
const addressOf = async (ws: string) =>
  (await db.query("select address from stores where workspace_id = $1", [ws]))
    .rows[0].address as string;
const closing = async () =>
  (
    await db.query(
      `select hooks, run_ids, tried_at < now() - interval '1 hour' due
       from auth.closing order by tried_at desc`,
    )
  ).rows;
const NOTHING =
  "forget: No case and no customer with that address was found in this store. Whoever was deleted before is not found by it any more. Of them stay their number at Shopify, what was done for them, any answer that was saved, an order that another customer's case rests on, and until the next daily run what the host stored. Nothing was changed.";
const IN_USE =
  "forget: A row is in use. Try again in a minute. Nothing was changed.";
const HOST =
  "What the host stored of these cases goes with the next daily run.";

/** A store, and a customer of its own with one closed case. */
async function shopWith(options?: Parameters<typeof caseOf>[3]) {
  const ws = await workspaceWith(db, {});
  const who = someone();
  await caseOf(db, ws, who, options);
  return { ws, who, address: await addressOf(ws) };
}
/** Whatever this does, nothing of the store changes, nor is a run written down. */
async function changesNothing<T>(ws: string, work: () => Promise<T>) {
  const before = [await rowsIn(db, ws), await closing()];
  const said = await work();
  expect([await rowsIn(db, ws), await closing()]).toEqual(before);
  return said;
}

const person = async (ws: string, table: string, email: string) => {
  const id = randomUUID();
  if (table === "former")
    return put(db, "auth.former", {
      organization_id: ws,
      user_id: id,
      name: "Ines",
      email,
    });
  await put(db, 'auth."user"', { id, name: "Ines", email });
  await put(db, "auth.member", {
    id,
    organization_id: ws,
    user_id: id,
    role: "approver",
    created_at: new Date(),
  });
};

describe("one customer is deleted", () => {
  test("nothing of theirs is left in any column of any table, others keep all, and their runs are written down", async () => {
    const { ws, who, address } = await shopWith({ at: new Date() });
    await caseOf(db, ws, who, {
      id: "case2",
      state: "taken_over",
      at: daysAgo(3),
    });
    await db.query(
      "update cases set run_id = null where workspace_id = $1 and id = 'case2'",
      [ws],
    );
    await caseOf(db, ws, someone(), {
      id: "case3",
      customer: "c2",
      orders: [2001, 2002],
    });
    const others = async () =>
      Object.entries(await rowsIn(db, ws)).map(([table, rows]) => [
        table,
        // Without the workspace's id: a random one can have 2001 in it.
        rows.filter((r) =>
          /case3|"c2"|p-c2|200[12]/.test(
            JSON.stringify({ ...r, workspace_id: "" }),
          ),
        ),
      ]);
    const before = await others();
    await db.query("delete from auth.closing");
    expect((await placesOf(db, who)).length).toBeGreaterThan(15);

    const said = await forget(address, who.email);
    expect(said).toMatchObject({ code: 0, err: "" });
    const [database, ...lines] = said.out.split(/\r?\n/);
    expect(database).toMatch(/^Database: shepley_own_\w+ on \S+$/);
    expect(lines).toEqual([
      `Deleted: the words of 2 cases, and the name and address of 1 customer. ${HOST}`,
    ]);
    expect(await placesOf(db, who)).toEqual([]);
    expect(await others()).toEqual(before);
    // Two hours old, so that the next sweep takes it.
    expect(await closing()).toEqual([
      { hooks: ["case:case2"], run_ids: ["wrun_case1"], due: true },
    ]);

    // A second time there is nothing to do.
    const again = await changesNothing(ws, () => forget(address, who.email));
    expect(again).toMatchObject({ code: 1, err: NOTHING });
    // What stays of them, though no address leads to it.
    const after = await rowsIn(db, ws);
    expect(after.shop_customers.map((c) => c.id).sort()).toEqual(["c1", "c2"]);
    expect(after.shop_orders.map((o) => o.number)).toContain(1007);
  });

  test("the same person in another store stays there", async () => {
    const { ws, who, address } = await shopWith();
    const elsewhere = await workspaceWith(db, {});
    await caseOf(db, elsewhere, who);
    const there = await rowsIn(db, elsewhere);
    expect((await forget(address, who.email)).code).toBe(0);
    expect(await rowsIn(db, elsewhere)).toEqual(there);
    expect(JSON.stringify(await rowsIn(db, ws))).not.toContain(who.name);
  });

  test("capitals make no difference, in what is typed or in what is stored", async () => {
    const { ws, who, address } = await shopWith();
    const loud = who.email.toUpperCase();
    await db.query(
      "update shop_customers set email = $2 where workspace_id = $1",
      [ws, loud],
    );
    await db.query("update cases set from_email = $2 where workspace_id = $1", [
      ws,
      loud.replace("MARA", "Mara"),
    ]);
    const typed = who.email.replace("mara", "mArA");
    expect((await forget(address.toUpperCase(), typed)).code).toBe(0);
    expect(await placesOf(db, who)).toEqual([]);
  });

  test("their cases from another address go too, and so do theirs from an address that Shopify does not know", async () => {
    for (const typed of ["at Shopify", "in the case"]) {
      const { ws, who, address } = await shopWith();
      const second = `quill.${who.email}`;
      await caseOf(db, ws, { ...who, email: second }, { id: "case2" });
      const said = await forget(
        address,
        typed === "at Shopify" ? who.email : second,
      );
      expect(said.out).toContain("the words of 2 cases");
      expect(await placesOf(db, who)).toEqual([]);
    }
  });

  // A customer changed their address at Shopify, and somebody else has it now.
  test("who has the address at our last copy is the one: of the other their case under it goes, and the rest stays with their other case", async () => {
    const { ws, who, address } = await shopWith();
    const former = someone();
    await caseOf(
      db,
      ws,
      { ...former, email: who.email },
      { id: "case2", customer: "c2", orders: [2001] },
    );
    await caseOf(db, ws, former, { id: "case3", customer: "c2", orders: [] });
    await db.query(
      "update shop_customers set email = $2 where workspace_id = $1 and id = 'c2'",
      [ws, former.email],
    );
    const said = await forget(address, who.email);
    expect(said.out).toContain(
      "the words of 2 cases, and the name and address of 1 customer.",
    );
    const { cases, shop_customers } = await rowsIn(db, ws);
    expect(cases.filter((c) => c.blanked_at).map((c) => c.id)).toEqual([
      "case1",
      "case2",
    ]);
    expect(shop_customers.map((c) => c.email).sort()).toEqual([
      "",
      former.email,
    ]);
  });

  test("where that was the other's only case, their name and orders go too, as with any last case, and it says so", async () => {
    const { ws, who, address } = await shopWith();
    const former = someone();
    await caseOf(
      db,
      ws,
      { ...former, email: who.email },
      { id: "case2", customer: "c2", orders: [2001, 2002] },
    );
    await db.query(
      "update shop_customers set email = $2 where workspace_id = $1 and id = 'c2'",
      [ws, former.email],
    );
    const said = await forget(address, who.email);
    expect(said.out).toContain(
      "Deleted: the words of 2 cases, and the name and address of 1 customer. The name and address of 1 other customer went too, as no case of theirs has words left.",
    );
    expect(await placesOf(db, former)).toEqual([]);
    const { shop_orders } = await rowsIn(db, ws);
    expect(shop_orders.map((o) => o.number)).toEqual([1007, 2001]);
  });

  test("a case that found nobody at Shopify has no customer, and goes", async () => {
    const { ws, who, address } = await shopWith({ customer: null, orders: [] });
    const said = await forget(address, who.email);
    expect(said.out).toContain(
      "the words of 1 case, and the name and address of 0 customers.",
    );
    expect(await placesOf(db, who)).toEqual([]);
    expect(await rowsIn(db, ws)).toMatchObject({ shop_customers: [] });
  });

  // The other wrote about an order of theirs, as a gift is written about.
  test("where another customer's open case rests on their order, the order stays without its owner until that case goes", async () => {
    const { ws, who, address } = await shopWith();
    const other = someone();
    await caseOf(db, ws, other, {
      id: "case2",
      customer: "c2",
      orders: [2001],
      state: "waiting",
    });
    await db.query(
      "update proposals set order_number = 1008 where workspace_id = $1 and case_id = 'case2'",
      [ws],
    );
    const orders = async () =>
      (await rowsIn(db, ws)).shop_orders.map((o) => o.number);
    const theirs = await placesOf(db, other);
    expect((await forget(address, who.email)).code).toBe(0);
    expect(await placesOf(db, who)).toEqual([]);
    expect(await placesOf(db, other)).toEqual(theirs);
    expect(await orders()).toEqual([1007, 1008, 2001]);

    await db.query(
      "update cases set state = 'closed' where workspace_id = $1 and id = 'case2'",
      [ws],
    );
    expect((await forget(address, other.email)).code).toBe(0);
    expect(await placesOf(db, other)).toEqual([]);
    // Something was done on the two that are left.
    expect(await orders()).toEqual([1007, 2001]);
  });

  test("a customer whose cases were blanked before, and whose name another's case kept, goes alone", async () => {
    const { ws, who, address } = await shopWith();
    await db.query("delete from auth.closing");
    await caseOf(db, ws, someone(), {
      id: "case2",
      customer: "c2",
      orders: [2001],
      state: "waiting",
    });
    await db.query(
      "update proposals set order_number = 1008 where workspace_id = $1 and case_id = 'case2'",
      [ws],
    );
    const client = await db.connect();
    await client.query("begin");
    await client.query("select set_config('app.workspace_id', $1, true)", [ws]);
    await client.query("select blank_case('case1')");
    await client.query("commit");
    client.release();
    expect(await placesOf(db, who)).toEqual([
      "shop_customers.email",
      "shop_customers.name",
      "shop_products.name",
      "shop_products.sku",
    ]);
    const said = await forget(address, who.email);
    expect(said.out).toMatch(
      /\nDeleted: the words of 0 cases, and the name and address of 1 customer\.$/,
    );
    expect(await placesOf(db, who)).toEqual([]);
    expect(await closing()).toEqual([]);
  });

  test("a store that left can have it done before its 48 hours are over", async () => {
    for (const store of [{ removed_at: new Date() }, { lost_at: new Date() }]) {
      const ws = await workspaceWith(db, store);
      const who = someone();
      await caseOf(db, ws, who);
      expect((await forget(await addressOf(ws), who.email)).code).toBe(0);
      expect(await placesOf(db, who)).toEqual([]);
    }
  });

  test("it works as an owner that may pass over row-level security too", async () => {
    const { who, address } = await shopWith();
    const said = await forget(address, who.email, own.urls.DATABASE_URL_OWNER);
    expect(said).toMatchObject({ code: 0, err: "" });
    expect(await placesOf(db, who)).toEqual([]);
  });
});

describe("what it says of what it leaves", () => {
  test.each([
    ["member"],
    ["former"],
  ])("the address is also one of the store's people, in %s: they stay, and the last line says so", async (table) => {
    const { ws, who, address } = await shopWith();
    await person(ws, table, who.email);
    const said = await forget(address, who.email);
    expect(said.out).toMatch(
      /This is also the address of somebody who works or worked in this store\. What is kept of them as that was not touched\.$/,
    );
    expect(await placesOf(db, who)).toEqual([
      table === "former" ? "former.email" : '"user".email',
    ]);
    // Of another store: nothing to say.
    const next = await shopWith();
    await person(ws, "former", next.who.email);
    const other = await forget(next.address, next.who.email);
    expect(other.out).not.toContain("works or worked");
  });

  const saveFrom = (ws: string, id: string) =>
    put(db, "answers", {
      workspace_id: ws,
      id: `ans_${id}`,
      kind: "late_parcel",
      question: "What if it is late?",
      ruling: "Send another one.",
      actions: JSON.stringify(["refund"]),
      '"when"': JSON.stringify({}),
      from_ask: `${id}-a1`,
      from_case: id,
      decided_by: "u1",
      policy_version: 1,
      review_on: new Date(),
    });

  test("answers that were saved from their cases stay, and are counted, also from one that was blanked before", async () => {
    const { ws, who, address } = await shopWith();
    for (const id of ["case2", "case3"])
      await caseOf(db, ws, who, { id, at: new Date() });
    await caseOf(db, ws, someone(), {
      id: "case4",
      customer: "c2",
      orders: [2001],
    });
    for (const id of ["case1", "case2", "case4"]) await saveFrom(ws, id);
    const client = await db.connect();
    await client.query("begin");
    await client.query("select set_config('app.workspace_id', $1, true)", [ws]);
    await client.query("select blank_case('case1')");
    await client.query("commit");
    client.release();

    const said = await forget(address, who.email);
    expect(said.out).toContain(
      "Deleted: the words of 2 cases, and the name and address of 1 customer.",
    );
    expect(said.out).toContain(
      "2 saved answers from cases of this customer can quote them. No saved answer is ever deleted. The shop sees them on its Answers page.",
    );
    expect((await rowsIn(db, ws)).answers).toHaveLength(3);

    // Now no address leads to them. It says how many there are of anybody.
    const again = await changesNothing(ws, () => forget(address, who.email));
    expect(again).toMatchObject({
      code: 1,
      err: NOTHING.replace(
        "Nothing was",
        "2 saved answers in this store are from cases whose words were deleted, and can quote a customer. Nothing was",
      ),
    });
    // The same for an address that never was there.
    const never = await changesNothing(ws, () =>
      forget(address, `never.${who.email}`),
    );
    expect(never.err).toBe(again.err);
  });

  /** Blanks one as the daily run does. */
  async function blank(ws: string, id: string) {
    const client = await db.connect();
    await client.query("begin");
    await client.query("select set_config('app.workspace_id', $1, true)", [ws]);
    await client.query("select blank_case($1)", [id]);
    await client.query("commit");
    client.release();
  }
  const NOBODYS =
    "from a case whose words were deleted before and that has no customer. Nobody can tell from here whether it quotes this customer.";

  test("an answer from a case that was blanked and never had a customer is told of too, as it can be theirs", async () => {
    // Shopify did not know the address then, and does not know it now.
    const { ws, who, address } = await shopWith({ customer: null, orders: [] });
    await saveFrom(ws, "case1");
    await blank(ws, "case1");
    await caseOf(db, ws, who, { id: "case2", customer: null, orders: [] });
    // Of these it is known whose they are: somebody else's.
    await caseOf(db, ws, someone(), {
      id: "case3",
      customer: "c3",
      orders: [2001],
    });
    await saveFrom(ws, "case3");
    await blank(ws, "case3");
    const elsewhere = await shopWith({ customer: null, orders: [] });
    await saveFrom(elsewhere.ws, "case1");
    await blank(elsewhere.ws, "case1");

    const said = await forget(address, who.email);
    expect(said.out).toMatch(
      new RegExp(`daily run\\. 1 saved answer in this store is ${NOBODYS}$`),
    );
    expect((await rowsIn(db, ws)).answers).toHaveLength(2);
  });

  test("both kinds of answers are counted apart, and what is deleted now is of the first", async () => {
    const { ws, who, address } = await shopWith();
    for (const id of ["case2", "case3"]) {
      await caseOf(db, ws, someone(), { id, customer: null, orders: [] });
      await saveFrom(ws, id);
      await blank(ws, id);
    }
    await caseOf(db, ws, who, { id: "case4", customer: null, orders: [] });
    await saveFrom(ws, "case4");
    const said = await forget(address, who.email);
    expect(said.out).toMatch(
      / 1 saved answer from cases of this customer can quote them\. No saved answer is ever deleted\. The shop sees them on its Answers page\. 2 saved answers in this store are from cases whose words were deleted before and that have no customer\. Nobody can tell from here whether they quote this customer\.$/,
    );
  });

  test("nobody is found, but the address is one of the store's people: it says that they stay", async () => {
    const { ws, address } = await shopWith();
    const { email } = someone();
    await person(ws, "former", email);
    const said = await changesNothing(ws, () => forget(address, email));
    expect(said.err).toBe(
      NOTHING.replace(
        "Nothing was",
        "This is also the address of somebody who works or worked in this store. What is kept of them as that was not touched. Nothing was",
      ),
    );
  });
});

describe("it stops before anything changes", () => {
  test.each<
    [string, ("waiting" | "working" | "executing" | "in_doubt")[], string]
  >([
    ["a question waits", ["waiting"], "1 open case"],
    ["the crew is at work", ["working"], "1 open case"],
    ["it is being carried out", ["executing"], "1 open case"],
    ["nobody knows what was done", ["in_doubt"], "1 case in doubt"],
    [
      "there are several",
      ["waiting", "in_doubt", "working", "in_doubt"],
      "2 open cases and 2 cases in doubt",
    ],
  ])("%s in a case of that customer", async (_, states, says) => {
    // One is closed, and stays as it is with the others.
    const { ws, who, address } = await shopWith();
    for (const [i, state] of states.entries())
      await caseOf(db, ws, who, { id: `open${i}`, state: state as "waiting" });
    // The last one came from another address, and is known by its customer.
    await db.query(
      "update cases set from_email = 'other@example.com' where workspace_id = $1 and id = $2",
      [ws, `open${states.length - 1}`],
    );
    const said = await changesNothing(ws, () => forget(address, who.email));
    expect(said).toMatchObject({
      code: 1,
      err: `forget: This customer has ${says}. The shop has to finish them first. Nothing was changed.`,
    });
  });

  // Without a file of settings there, as the one here has the real address.
  test("without the address of the database it says that nothing was changed", async () => {
    const empty = mkdtempSync(join(tmpdir(), "forget-"));
    onTestFinished(() => rmSync(empty, { recursive: true }));
    expect(
      await run(
        [
          ...["--store", "example-store.myshopify.com"],
          ...["--customer", "mara@example.com"],
        ],
        "",
        empty,
      ),
    ).toEqual({
      code: 1,
      out: "",
      err: "forget: Set DATABASE_URL_OWNER. See .env.example. Nothing was changed.",
    });
  });

  test("no server, or no such database: it says so, and that nothing was changed", async () => {
    const at = (change: (url: URL) => void) => {
      const url = new URL(weak);
      change(url);
      return url.href;
    };
    for (const url of [
      at((u) => {
        u.host = "127.0.0.1:9";
      }),
      at((u) => {
        u.pathname = "/shepley_own_none";
      }),
    ]) {
      const said = await forget(
        "example-store.myshopify.com",
        "mara@example.com",
        url,
      );
      expect(said).toMatchObject({ code: 1, out: "" });
      expect(said.err).toMatch(/^forget: .+\r?\nNothing was changed\.$/);
    }
  });

  test("an open case of another customer stops nothing", async () => {
    const { ws, who, address } = await shopWith();
    await caseOf(db, ws, someone(), {
      id: "case2",
      customer: "c2",
      orders: [2001],
      state: "in_doubt",
    });
    expect((await forget(address, who.email)).code).toBe(0);
  });

  test("another address than the whole one of a customer finds nobody", async () => {
    const { ws, who, address } = await shopWith();
    const [name, tag] = who.email.split(/[.@]/);
    const some = [
      `${tag}@example.com`,
      `${name}.${tag}@example.co`,
      `x${who.email}`,
      `${who.email}.au`,
      "%@example.com",
      `${name}.%@example.com`,
      who.email.replace(".", "_"),
      `${name}_${tag}@example.com`,
      `${"_".repeat(name.length + 1 + tag.length)}@example.com`,
    ];
    for (const email of some) {
      const said = await changesNothing(ws, () => forget(address, email));
      expect(said, email).toMatchObject({ code: 1, err: NOTHING });
    }
  });

  test("the address of another store finds nobody there, and one that is no store of ours is refused", async () => {
    const { ws, who } = await shopWith();
    const theirs = await shopWith();
    const said = await changesNothing(ws, () =>
      changesNothing(theirs.ws, () => forget(theirs.address, who.email)),
    );
    expect(said).toMatchObject({ code: 1, err: NOTHING });
    const none = await changesNothing(ws, () =>
      forget(`example-store-${randomUUID()}.myshopify.com`, who.email),
    );
    expect(none).toMatchObject({
      code: 1,
      err: "forget: No store has that address. Nothing was changed.",
    });
  });

  test("whatever else is typed is refused before the database is asked, and is not repeated", async () => {
    const { ws, who, address } = await shopWith();
    const both = ["--store", address, "--customer", who.email];
    const wrong = [
      [],
      ["--store", address],
      ["--customer", who.email],
      [address, who.email],
      [...both, who.email],
      [...both, "--customer", "other@example.com"],
      [...both, "--store", "other-store.myshopify.com"],
      [...both, "--off"],
      ["--store", address, `--${who.email}`],
      ["--store", address, "--customer", "%"],
      ["--store", address, "--customer", ""],
      ["--store", address, "--customer", who.email.split("@")[0]],
      ["--store", address, "--customer", `${who.email}, other@example.com`],
      ["--store", address, "--customer", ` ${who.email}`],
      ["--store", "%.myshopify.com", "--customer", who.email],
      ["--store", address.split(".")[0], "--customer", who.email],
      ["--store", `https://${address}`, "--customer", who.email],
      ["--store", ws, "--customer", who.email],
      ["--store", "", "--customer", who.email],
    ];
    await changesNothing(ws, async () => {
      const all = await Promise.all(wrong.map((args) => run(args)));
      for (const [i, said] of all.entries())
        expect(said, String(i)).toEqual({
          code: 1,
          out: "",
          err: "forget: Type pnpm forget --store example-store.myshopify.com --customer mara@example.com, with the whole address of each. Nothing was changed.",
        });
    });
  }, 60_000);

  test("an address of the database that is not whole is refused, and not repeated", async () => {
    const all = await Promise.all(
      broken.map((url) =>
        forget("example-store.myshopify.com", "mara@example.com", url),
      ),
    );
    for (const said of all)
      expect(said).toEqual({
        code: 1,
        out: "",
        err: "forget: DATABASE_URL_OWNER is not a whole address. See .env.example. Nothing was changed.",
      });
  }, 60_000);
});

describe("somebody is at work at that moment", () => {
  /** What the script waits for while this has not ended. */
  async function meanwhile(
    ws: string,
    args: [string, string],
    first: string,
    then?: string,
  ) {
    const client = await db.connect();
    try {
      await client.query("begin");
      const { rows } = await client.query("select pg_backend_pid() pid");
      await client.query(first, [ws]);
      const said = forget(...args);
      await vi.waitFor(async () => {
        const { rowCount } = await db.query(
          "select from pg_stat_activity where $1 = any (pg_blocking_pids(pid))",
          [rows[0].pid],
        );
        expect(rowCount).toBe(1);
      }, 10_000);
      if (then) {
        await client.query(then, [ws]);
        await client.query("commit");
      }
      return await said;
    } finally {
      await client.query("rollback");
      client.release();
    }
  }

  test("a case that stays in use: it gives up after five seconds, and nothing changed", async () => {
    const { ws, who, address } = await shopWith();
    const said = await changesNothing(ws, () =>
      meanwhile(
        ws,
        [address, who.email],
        "select from cases where workspace_id = $1 for update",
      ),
    );
    expect(said).toMatchObject({ code: 1, err: IN_USE });
  }, 20_000);

  test("the connection is cut before the end: nothing was changed, and it says so", async () => {
    const { ws, who, address } = await shopWith();
    const said = await changesNothing(ws, () =>
      meanwhile(
        ws,
        [address, who.email],
        "select from cases where workspace_id = $1 for update",
        `select pg_terminate_backend(pid) from pg_stat_activity
         where pg_backend_pid() = any (pg_blocking_pids(pid)) and $1 <> ''`,
      ),
    );
    expect(said.code).toBe(1);
    expect(said.err).toMatch(/^forget: .+\r?\nNothing was changed\.$/);
  });

  test("the connection is cut while it is being stored: it does not say that nothing was changed", async () => {
    const { ws, who, address } = await shopWith();
    await db.query(
      `create function cut() returns trigger language plpgsql security definer
         as $$ begin perform pg_terminate_backend(pg_backend_pid()); return null; end $$;
       create constraint trigger cut after update on shop_customers
         deferrable initially deferred for each row execute function cut()`,
    );
    const said = await forget(address, who.email).finally(() =>
      db.query("drop function cut cascade"),
    );
    expect(said.code).toBe(1);
    expect(said.err).toMatch(
      /^forget: .+\r?\nNobody can tell from here whether it was done\. Run it again to be sure\.$/,
    );
    // Here it was not, and the second time does it.
    expect((await placesOf(db, who)).length).toBeGreaterThan(15);
    expect((await forget(address, who.email)).code).toBe(0);
    expect(await placesOf(db, who)).toEqual([]);
    expect((await rowsIn(db, ws)).cases[0].blanked_at).not.toBeNull();
  });

  test("a case that is opened again meanwhile stops it", async () => {
    const { ws, who, address } = await shopWith();
    const said = await meanwhile(
      ws,
      [address, who.email],
      "select from cases where workspace_id = $1 for update",
      "update cases set state = 'waiting' where workspace_id = $1",
    );
    expect(said.err).toContain("This customer has 1 open case.");
    expect((await placesOf(db, who)).length).toBeGreaterThan(15);
  });

  test("a new case that gets this customer meanwhile is seen, and nothing changed", async () => {
    const { ws, who, address } = await shopWith();
    await caseOf(db, ws, someone(), {
      id: "case2",
      customer: null,
      orders: [],
      state: "working",
    });
    const said = await meanwhile(
      ws,
      [address, who.email],
      "select from shop_customers where workspace_id = $1 and id = 'c1' for update",
      "update cases set customer_id = 'c1' where workspace_id = $1 and id = 'case2'",
    );
    expect(said).toMatchObject({ code: 1, err: IN_USE });
    const { cases } = await rowsIn(db, ws);
    expect(cases.map((c) => c.blanked_at)).toEqual([null, null]);
  });
});
