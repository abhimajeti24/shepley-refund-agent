import { count, eq, sql } from "drizzle-orm";
import pg from "pg";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { withWorkspace } from "@/db/client";
import {
  answers,
  answerUses,
  askMails,
  asks,
  caseEvents,
  cases,
  limits,
  misfits,
  policyVersions,
  proposals,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  stores,
} from "@/db/schema";
import { defaultLimits } from "@/gate/limits";
import { builtInDays } from "@/shop/policy";
import { storeOf } from "@/shop/store";
import { seedAnswer } from "../evals/fixture";
import { bareWorkspace, owner } from "./helpers/db";

let a: string;
let b: string;
beforeAll(async () => {
  [a, b] = await Promise.all([bareWorkspace(), bareWorkspace()]);
});

const customer = (workspaceId: string, id: string) => ({
  workspaceId,
  id,
  name: "Test Person",
  email: `${id}@example.com`,
  createdAt: new Date(),
});
const order = (workspaceId: string, customerId: string) => ({
  workspaceId,
  id: "o1",
  number: 1,
  customerId,
  status: "delivered" as const,
  totalCents: 100,
  cardLast4: "4242",
  orderedAt: new Date(),
});
const refund = (workspaceId: string, id: string) => ({
  workspaceId,
  id,
  caseId: "case1",
  orderId: "o1",
  kind: "refund" as const,
  amountCents: 100,
  lines: [],
});
/** A customer with one order, one case, one event and one action. */
const workedCase = async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    await tx.insert(shopCustomers).values(customer(ws, "c1"));
    await tx.insert(shopOrders).values(order(ws, "c1"));
    await tx.insert(cases).values({
      workspaceId: ws,
      id: "case1",
      customerId: "c1",
      fromEmail: "c1@example.com",
      subject: "Refund",
      message: "Please.",
      state: "working",
    });
    await tx.insert(caseEvents).values({
      workspaceId: ws,
      caseId: "case1",
      seq: 1,
      kind: "outcome",
      data: {},
    });
    await tx.insert(shopActions).values(refund(ws, "a1"));
  });
  return ws;
};
const countCustomers = (workspaceId: string) =>
  withWorkspace(workspaceId, async (tx) => {
    const [row] = await tx.select({ n: count() }).from(shopCustomers);
    return row.n;
  });
/** Drizzle wraps database errors, so the Postgres message sits on `cause`. */
const reason = async (run: Promise<unknown>) =>
  run.then(
    () => "nothing was refused",
    (e) => String(e.cause?.message ?? e.message),
  );

describe("through the app's own door", () => {
  test("reads only its own rows", async () => {
    await withWorkspace(a, (tx) =>
      tx.insert(shopCustomers).values(customer(a, "c1")),
    );
    expect(await countCustomers(a)).toBe(1);
    expect(await countCustomers(b)).toBe(0);
  });

  test("cannot write as another workspace", async () => {
    const run = withWorkspace(b, (tx) =>
      tx.insert(shopCustomers).values(customer(a, "intruder")),
    );
    expect(await reason(run)).toMatch(/row-level security/);
  });

  test("cannot move a row into another workspace", async () => {
    await withWorkspace(b, (tx) =>
      tx.insert(shopCustomers).values(customer(b, "mover")),
    );
    const run = withWorkspace(b, (tx) =>
      tx
        .update(shopCustomers)
        .set({ workspaceId: a })
        .where(eq(shopCustomers.id, "mover")),
    );
    expect(await reason(run)).toMatch(/row-level security/);
  });

  test("cannot link to another workspace's customer", async () => {
    await withWorkspace(a, (tx) =>
      tx.insert(shopCustomers).values(customer(a, "only-in-a")),
    );
    const run = withWorkspace(b, (tx) =>
      tx.insert(shopOrders).values(order(b, "only-in-a")),
    );
    expect(await reason(run)).toMatch(/foreign key/);
  });

  test("asked for one moment, it sees nothing that is stored after, only its own rows, and writes nothing", async () => {
    const [mine, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
    const add = (ws: string, id: string) =>
      withWorkspace(ws, (tx) =>
        tx.insert(shopCustomers).values(customer(ws, id)),
      );
    await add(mine, "c1");
    await add(other, "c1");
    const once = {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    } as const;
    const seen = await withWorkspace(
      mine,
      async (tx) => {
        await add(mine, "c2");
        return tx.$count(shopCustomers);
      },
      once,
    );
    expect(seen).toBe(1);
    const writing = withWorkspace(
      mine,
      (tx) => tx.insert(shopCustomers).values(customer(mine, "c3")),
      once,
    );
    expect(await reason(writing)).toMatch(/read-only transaction/);
    // Nothing of it stays with the connection.
    await add(mine, "c3");
    expect(await countCustomers(mine)).toBe(3);
  });

  test("empty workspace id is refused", async () => {
    const fn = vi.fn();
    await expect(withWorkspace("", fn)).rejects.toThrow(/workspace/i);
    expect(fn).not.toHaveBeenCalled();
  });

  test("a failed callback rolls back", async () => {
    const before = await countCustomers(a);
    const run = withWorkspace(a, async (tx) => {
      await tx.insert(shopCustomers).values(customer(a, "ghost"));
      throw new Error("stop here");
    });
    await expect(run).rejects.toThrow("stop here");
    expect(await countCustomers(a)).toBe(before);
  });
});

test("no workspace set means no rows, even on a connection that had one", async () => {
  await withWorkspace(a, (tx) =>
    tx.insert(shopCustomers).values(customer(a, "leftover")),
  );
  const app = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await app.connect();
  const rows = async () =>
    (await app.query("select 1 from shop_customers")).rowCount;
  try {
    expect(await rows()).toBe(0);
    await app.query("begin");
    await app.query("select set_config('app.workspace_id', $1, true)", [a]);
    expect(await rows()).toBeGreaterThan(0);
    await app.query("commit");
    expect(await rows()).toBe(0);
  } finally {
    await app.end();
  }
});

test("deleting a workspace deletes its shop rows", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    await tx.insert(shopCustomers).values(customer(ws, "c1"));
    await tx.insert(shopOrders).values(order(ws, "c1"));
    await tx.insert(shopProducts).values({
      workspaceId: ws,
      id: "p1",
      sku: "P-1",
      name: "Tent",
      category: "tents",
      priceCents: 100,
    });
    await tx.insert(shopOrderLines).values({
      workspaceId: ws,
      id: "l1",
      orderId: "o1",
      productId: "p1",
      quantity: 1,
      unitCents: 100,
    });
  });
  await owner.query("delete from auth.organization where id = $1", [ws]);
  const { rows } = await owner.query(
    `select (select count(*)::int from shop_customers where workspace_id = $1) customers,
            (select count(*)::int from shop_orders where workspace_id = $1) orders,
            (select count(*)::int from shop_products where workspace_id = $1) products,
            (select count(*)::int from shop_order_lines where workspace_id = $1) lines`,
    [ws],
  );
  expect(rows).toEqual([{ customers: 0, orders: 0, products: 0, lines: 0 }]);
});

test("deleting a workspace deletes its cases", async () => {
  const ws = await workedCase();
  const counts = async () =>
    (
      await owner.query(
        `select (select count(*)::int from cases where workspace_id = $1) cases,
                (select count(*)::int from case_events where workspace_id = $1) events,
                (select count(*)::int from shop_actions where workspace_id = $1) actions`,
        [ws],
      )
    ).rows;
  expect(await counts()).toEqual([{ cases: 1, events: 1, actions: 1 }]);
  await owner.query("delete from auth.organization where id = $1", [ws]);
  expect(await counts()).toEqual([{ cases: 0, events: 0, actions: 0 }]);
});

test("history cannot be rewritten", async () => {
  const ws = await workedCase();
  const refused = (run: Parameters<typeof withWorkspace>[1]) =>
    reason(withWorkspace(ws, run));
  expect(
    await Promise.all([
      refused((tx) => tx.update(caseEvents).set({ costMicros: 1 })),
      refused((tx) => tx.delete(caseEvents)),
      refused((tx) => tx.update(shopActions).set({ amountCents: 1 })),
      refused((tx) => tx.delete(shopActions)),
      refused((tx) => tx.delete(cases)),
    ]),
  ).toEqual([
    "permission denied for table case_events",
    "permission denied for table case_events",
    "permission denied for table shop_actions",
    "permission denied for table shop_actions",
    "permission denied for table cases",
  ]);
});

test("saved answers and their uses stay in their workspace, and are not rewritten", async () => {
  const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
  const use = await withWorkspace(ws, async (tx) => {
    const answerId = await seedAnswer(
      tx,
      {
        kind: "policy_silent",
        question: "May the address be changed?",
        ruling: "Yes, before the parcel is packed.",
        actions: ["reply_only"],
        when: {
          daysSinceDeliveryAtMost: null,
          daysSinceOrderAtMost: null,
          daysLateAtLeast: null,
          category: null,
          orderStatus: "processing",
          intent: "delivery",
        },
      },
      new Date(),
    );
    const [p] = await tx.select().from(proposals);
    const use = {
      workspaceId: ws,
      answerId,
      proposalId: p.id,
      caseId: p.caseId,
      facts: {
        daysSinceOrder: null,
        daysSinceDelivery: null,
        daysLate: null,
        finalSale: false,
        categories: [],
        orderStatus: null,
        intent: null,
      },
    };
    await tx.insert(answerUses).values(use);
    return use;
  });
  const seen = (workspaceId: string) =>
    withWorkspace(workspaceId, async (tx) => [
      (await tx.select().from(answers)).length,
      (await tx.select().from(answerUses)).length,
    ]);
  expect(await seen(ws)).toEqual([1, 1]);
  expect(await seen(other)).toEqual([0, 0]);
  // The versions it was confirmed for before may be added to.
  await withWorkspace(ws, (tx) =>
    tx.update(answers).set({ earlierVersions: [1] }),
  );

  const refused = (
    workspaceId: string,
    run: Parameters<typeof withWorkspace>[1],
  ) => reason(withWorkspace(workspaceId, run));
  expect(
    await refused(other, (tx) => tx.insert(answerUses).values(use)),
  ).toMatch(/row-level security/);
  expect(
    await refused(other, (tx) =>
      tx.insert(answerUses).values({ ...use, workspaceId: other }),
    ),
  ).toMatch(/foreign key/);
  expect([
    await refused(ws, (tx) => tx.delete(answers)),
    await refused(ws, (tx) =>
      tx.update(answerUses).set({ caseId: use.caseId }),
    ),
    await refused(ws, (tx) => tx.delete(answerUses)),
  ]).toEqual([
    "permission denied for table answers",
    "permission denied for table answer_uses",
    "permission denied for table answer_uses",
  ]);

  await owner.query("delete from auth.organization where id = $1", [ws]);
  const { rows } = await owner.query(
    `select (select count(*)::int from answers where workspace_id = $1) answers,
            (select count(*)::int from answer_uses where workspace_id = $1) uses`,
    [ws],
  );
  expect(rows).toEqual([{ answers: 0, uses: 0 }]);
});

test("versions of the policy and the limits stay in their workspace, and are not rewritten", async () => {
  const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
  const row = { workspaceId: ws, version: 2, author: "u1" };
  await withWorkspace(ws, async (tx) => {
    await tx
      .insert(policyVersions)
      .values({ ...row, days: builtInDays, clauses: [] });
    await tx.insert(limits).values({ ...row, values: defaultLimits });
  });
  const seen = (workspaceId: string) =>
    withWorkspace(workspaceId, async (tx) => [
      await tx.$count(policyVersions),
      await tx.$count(limits),
    ]);
  expect([await seen(ws), await seen(other)]).toEqual([
    [1, 1],
    [0, 0],
  ]);

  const refused = (run: Parameters<typeof withWorkspace>[1]) =>
    reason(withWorkspace(ws, run));
  expect([
    await refused((tx) => tx.update(policyVersions).set({ clauses: ["x"] })),
    await refused((tx) => tx.delete(policyVersions)),
    await refused((tx) => tx.update(limits).set({ values: {} })),
    await refused((tx) => tx.delete(limits)),
  ]).toEqual([
    "permission denied for table policy_versions",
    "permission denied for table policy_versions",
    "permission denied for table limits",
    "permission denied for table limits",
  ]);

  await owner.query("delete from auth.organization where id = $1", [ws]);
  const { rows } = await owner.query(
    `select (select count(*)::int from policy_versions where workspace_id = $1) policy,
            (select count(*)::int from limits where workspace_id = $1) limits`,
    [ws],
  );
  expect(rows).toEqual([{ policy: 0, limits: 0 }]);
});

test("mails about asks stay in their workspace, and are only marked as done", async () => {
  const [ws, other] = await Promise.all([workedCase(), bareWorkspace()]);
  const mail = {
    workspaceId: ws,
    askId: "ask1",
    userId: "u1",
    kind: "first" as const,
  };
  await withWorkspace(ws, async (tx) => {
    await tx.insert(asks).values({
      workspaceId: ws,
      id: "ask1",
      caseId: "case1",
      rule: "stuck",
      question: "What now?",
      found: [],
      wouldDo: "",
    });
    await tx.insert(askMails).values(mail);
  });
  const seen = (workspaceId: string) =>
    withWorkspace(workspaceId, (tx) => tx.$count(askMails));
  expect([await seen(ws), await seen(other)]).toEqual([1, 0]);

  const refused = (
    workspaceId: string,
    run: Parameters<typeof withWorkspace>[1],
  ) => reason(withWorkspace(workspaceId, run));
  const add = (workspaceId: string, change: object) =>
    refused(workspaceId, (tx) =>
      tx.insert(askMails).values({ ...mail, ...change }),
    );
  expect(await add(other, { userId: "u2" })).toMatch(/row-level security/);
  expect(await add(other, { workspaceId: other })).toMatch(/foreign key/);
  expect(await add(ws, {})).toMatch(/duplicate key/);
  expect(await add(ws, { kind: "third" })).toMatch(/ask_mails_kind/);
  const change = (values: object) =>
    refused(ws, (tx) => tx.update(askMails).set(values));
  expect(await change({ doneAt: new Date() })).toBe("nothing was refused");
  expect([
    await change({ askId: "ask2" }),
    await change({ userId: "u2" }),
    await change({ kind: "reminder" }),
    await change({ createdAt: new Date() }),
    await refused(ws, (tx) => tx.delete(askMails)),
  ]).toEqual(Array(5).fill("permission denied for table ask_mails"));

  await owner.query("delete from auth.organization where id = $1", [ws]);
  const { rows } = await owner.query(
    "select count(*)::int n from ask_mails where workspace_id = $1",
    [ws],
  );
  expect(rows).toEqual([{ n: 0 }]);
});

test("a store stays in its workspace, and the app reads no token of it", async () => {
  const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
  const address = `example-store-${ws.slice(3)}.myshopify.com`;
  await owner.query(
    `insert into stores (workspace_id, address, access_token, refresh_token, state_hash)
     values ($1, $2, 'sealed', 'sealed', 'hash')`,
    [ws, address],
  );
  const confirm = (workspaceId: string) =>
    withWorkspace(workspaceId, async (tx) => {
      const { rowCount } = await tx
        .update(stores)
        .set({ policyConfirmedBy: "u1", policyConfirmedAt: new Date() });
      return rowCount;
    });
  expect(await withWorkspace(other, storeOf)).toBeNull();
  expect(await confirm(other)).toBe(0);
  expect(await withWorkspace(ws, storeOf)).toEqual({
    address,
    state: "new",
    currency: null,
    name: null,
    policyConfirmedAt: null,
    policyConfirmedBy: null,
  });
  expect(await confirm(ws)).toBe(1);
  expect((await withWorkspace(ws, storeOf))?.policyConfirmedAt).toEqual(
    expect.any(Date),
  );

  const refused = (statement: string) =>
    reason(withWorkspace(ws, (tx) => tx.execute(sql.raw(statement))));
  for (const statement of [
    "select access_token from stores",
    "select refresh_token from stores",
    "select state_hash from stores",
    "select state_by from stores",
    "select state_until from stores",
    "select * from stores",
    "update stores set address = 'other-store.myshopify.com'",
    "update stores set connected_at = now()",
    "update stores set name = 'Moss Bikes'",
    "update stores set access_token = null",
    `insert into stores (workspace_id, address) values ('${ws}', 'other-store.myshopify.com')`,
    "delete from stores",
  ])
    expect(await refused(statement), statement).toBe(
      "permission denied for table stores",
    );

  await owner.query("delete from auth.organization where id = $1", [ws]);
  const { rows } = await owner.query(
    "select count(*)::int n from stores where address = $1",
    [address],
  );
  expect(rows).toEqual([{ n: 0 }]);
});

test("a store has one spelling, one workspace, and a currency we know", async () => {
  const [ws, other] = await Promise.all([bareWorkspace(), bareWorkspace()]);
  const add = (workspaceId: string, address: string, currency: string | null) =>
    reason(
      owner.query(
        "insert into stores (workspace_id, address, currency) values ($1, $2, $3)",
        [workspaceId, address, currency],
      ),
    );
  const address = `example-store-${ws.slice(3)}.myshopify.com`;
  expect(await add(ws, address.replace("e", "E"), null)).toMatch(
    /stores_address/,
  );
  expect(await add(ws, "example.com", null)).toMatch(/stores_address/);
  expect(await add(ws, address, "EUR")).toMatch(/stores_currency/);
  expect(await add(ws, address, "INR")).toBe("nothing was refused");
  expect(await add(other, address, "INR")).toMatch(/duplicate key/);
  const call = (name: string | null) =>
    reason(
      owner.query("update stores set name = $2 where workspace_id = $1", [
        ws,
        name,
      ]),
    );
  for (const name of [null, "M", "🚲".repeat(100)])
    expect(await call(name)).toBe("nothing was refused");
  for (const name of ["", "🚲".repeat(101)])
    expect(await call(name)).toMatch(/stores_name/);
});

test("why a case did not fit stays in its workspace, once each, and is not rewritten", async () => {
  const [ws, other] = await Promise.all([workedCase(), bareWorkspace()]);
  const row = {
    workspaceId: ws,
    caseId: "case1",
    reason: "edited" as const,
  };
  const add = (workspaceId: string, change: object = {}) =>
    reason(
      withWorkspace(workspaceId, (tx) =>
        tx.insert(misfits).values({ ...row, ...change }),
      ),
    );
  expect(await add(ws)).toBe("nothing was refused");
  expect(await add(ws, { reason: "unpaid" })).toBe("nothing was refused");
  expect(await add(ws)).toMatch(/duplicate key/);
  expect(await add(other)).toMatch(/row-level security/);
  expect(await add(other, { workspaceId: other })).toMatch(/foreign key/);
  const seen = (workspaceId: string) =>
    withWorkspace(workspaceId, (tx) => tx.$count(misfits));
  expect([await seen(ws), await seen(other)]).toEqual([2, 0]);
  expect([
    await reason(
      withWorkspace(ws, (tx) => tx.update(misfits).set({ reason: "unpaid" })),
    ),
    await reason(withWorkspace(ws, (tx) => tx.delete(misfits))),
  ]).toEqual(Array(2).fill("permission denied for table misfits"));

  await owner.query("delete from auth.organization where id = $1", [ws]);
  const { rows } = await owner.query(
    "select count(*)::int n from misfits where workspace_id = $1",
    [ws],
  );
  expect(rows).toEqual([{ n: 0 }]);
});

test("only an order that does not fit may cost nothing, or have more refunded than was paid", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, (tx) =>
    tx.insert(shopCustomers).values(customer(ws, "c1")),
  );
  const add = (change: object) =>
    reason(
      withWorkspace(ws, (tx) =>
        tx.insert(shopOrders).values({ ...order(ws, "c1"), ...change }),
      ),
    );
  const money = /shop_orders_money/;
  expect(await add({ totalCents: 0 })).toMatch(money);
  expect(await add({ refundedCents: 101 })).toMatch(money);
  expect(await add({ refundedCents: -1 })).toMatch(money);
  // No reason at all is no way around it.
  expect(await add({ totalCents: 0, misfit: [] })).toMatch(
    /shop_orders_misfit/,
  );
  expect(await add({ totalCents: 0, misfit: ["unpaid"] })).toBe(
    "nothing was refused",
  );
  expect(
    await add({
      id: "o2",
      number: 2,
      refundedCents: 101,
      misfit: ["over_refunded"],
    }),
  ).toBe("nothing was refused");
});

test("one action per case, ever", async () => {
  const ws = await workedCase();
  const again = withWorkspace(ws, (tx) =>
    tx.insert(shopActions).values(refund(ws, "a2")),
  );
  expect(await reason(again)).toMatch(/duplicate key.*shop_actions_case/);
});

// These read the catalogue, so a table added later fails here until it is protected.
describe.concurrent("the database itself", () => {
  test("every public table is protected", async () => {
    const { rows } = await owner.query(`
      select c.relname, c.relrowsecurity rls, c.relforcerowsecurity forced,
        (select coalesce(json_agg(json_build_object('roles', p.roles::text,
            'command', p.cmd, 'using', p.qual, 'check', p.with_check)
            order by p.roles::text, p.cmd), '[]')
          from pg_policies p
          where p.schemaname = 'public' and p.tablename = c.relname
            and p.policyname <> 'blanking') policies,
        exists(select 1 from pg_attribute a
               where a.attrelid = c.oid and a.attname = 'workspace_id' and a.attnotnull) tenant
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r','p')`);
    expect(rows.length).toBeGreaterThanOrEqual(8);
    const sameWorkspace =
      "(workspace_id = current_setting('app.workspace_id'::text, true))";
    // The one table that is about no shop. The app and the sign-in role read it
    // and no more, and only the owner of the tables writes it.
    const switches = rows.filter((r) => r.relname === "site_stop");
    const { rows: me } = await owner.query("select current_user::text name");
    const all = { using: "true", check: "true" };
    expect(switches).toEqual([
      {
        relname: "site_stop",
        rls: true,
        forced: true,
        tenant: false,
        policies: [
          { roles: `{${me[0].name}}`, command: "ALL", ...all },
          { roles: "{shepley_app}", command: "SELECT", ...all, check: null },
          { roles: "{shepley_auth}", command: "SELECT", ...all, check: null },
        ].sort((a, b) => (a.roles < b.roles ? -1 : 1)),
      },
    ]);
    // What calls to a model cost. Its limit is one for all shops, so only the
    // sign-in role writes it. The app is not let in. The owner reads it, and
    // corrects it after an outage.
    const spent = rows.filter((r) => r.relname === "ai_months");
    expect(spent).toEqual([
      {
        relname: "ai_months",
        rls: true,
        forced: true,
        tenant: true,
        policies: [
          { roles: `{${me[0].name}}`, command: "SELECT", ...all, check: null },
          { roles: `{${me[0].name}}`, command: "UPDATE", ...all },
          { roles: "{shepley_auth}", command: "ALL", ...all },
        ].sort((a, b) => (a.roles < b.roles ? -1 : 1)),
      },
    ]);
    for (const { relname, ...found } of rows.filter(
      (r) => ![...switches, ...spent].includes(r),
    ))
      expect({ relname, ...found }).toEqual({
        relname,
        rls: true,
        forced: true,
        tenant: true,
        policies: [
          {
            roles: "{shepley_app}",
            command: "ALL",
            using: sameWorkspace,
            check: sameWorkspace,
          },
          // Shopify's messages name a store and no workspace, and only the
          // sign-in role handles its tokens. No other table lets it in. The owner
          // finds a store by its address there, for `pnpm forget`.
          ...(relname === "stores"
            ? [
                { roles: "{shepley_auth}", command: "ALL", ...all },
                {
                  roles: `{${me[0].name}}`,
                  command: "SELECT",
                  ...all,
                  check: null,
                },
              ]
            : []),
        ].sort((a, b) => (a.roles < b.roles ? -1 : 1)),
      });
  });

  // The owner of the tables is held by row-level security too. What deletes a
  // customer's words works with its rights, and sees one workspace like the app.
  test("the owner reaches what a case needs to be blanked, in one workspace", async () => {
    const { rows } = await owner.query(`
      select tablename, cmd command, qual using, with_check "check",
        roles::text = '{' || current_user || '}' owner_alone
      from pg_policies where schemaname = 'public' and policyname = 'blanking'
      order by tablename collate "C"`);
    const sameWorkspace =
      "(workspace_id = current_setting('app.workspace_id'::text, true))";
    const reads = ["answers", "executions", "shop_order_lines", "stores"];
    const changes = [
      "asks",
      "case_events",
      "cases",
      "decisions",
      "proposals",
      "shop_actions",
      "shop_customers",
      "shop_orders",
      "shop_products",
    ];
    expect(rows).toEqual(
      [...changes, ...reads].sort().map((tablename) => ({
        tablename,
        command: reads.includes(tablename) ? "SELECT" : "ALL",
        using: sameWorkspace,
        check: reads.includes(tablename) ? null : sameWorkspace,
        owner_alone: true,
      })),
    );
  });

  test("no view in public, since views skip the caller's row security", async () => {
    const { rows } = await owner.query(`
      select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('v','m')
        and not coalesce(c.reloptions::text ~ 'security_invoker=(true|on|1)', false)`);
    expect(rows).toEqual([]);
  });

  test("every foreign key between tenant tables includes workspace_id", async () => {
    const { rows } = await owner.query(`
      select con.conname,
        exists(select 1 from unnest(con.conkey, con.confkey) k(here, there)
          join pg_attribute x on x.attrelid = con.conrelid and x.attnum = k.here
          join pg_attribute y on y.attrelid = con.confrelid and y.attnum = k.there
          where x.attname = 'workspace_id' and y.attname = 'workspace_id') scoped
      from pg_constraint con
      join pg_class f on f.oid = con.conrelid join pg_class t on t.oid = con.confrelid
      where con.contype = 'f' and f.relnamespace = 'public'::regnamespace
        and t.relnamespace = 'public'::regnamespace`);
    expect(rows.length).toBeGreaterThanOrEqual(4);
    expect(rows.filter((r) => !r.scoped)).toEqual([]);
  });

  test("the app roles are powerless outside their job", async () => {
    const { rows } = await owner.query(`
      select rolname, rolsuper, rolbypassrls, rolcreaterole, rolcreatedb,
        (select count(*)::int from pg_class c where c.relowner = r.oid) owns,
        (select count(*)::int from pg_auth_members m where m.member = r.oid) member_of
      from pg_roles r where rolname in ('shepley_app', 'shepley_auth') order by 1`);
    const nothing = {
      rolsuper: false,
      rolbypassrls: false,
      rolcreaterole: false,
      rolcreatedb: false,
      owns: 0,
      member_of: 0,
    };
    expect(rows).toEqual([
      { rolname: "shepley_app", ...nothing },
      { rolname: "shepley_auth", ...nothing },
    ]);

    const attempts = async (url: string | undefined, statements: string[]) => {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      const refused = [];
      for (const s of statements) refused.push(await reason(client.query(s)));
      await client.end();
      return refused;
    };
    const denied = /permission denied|must be owner/;
    const [asApp, asAuth] = await Promise.all([
      attempts(process.env.DATABASE_URL, [
        "select * from auth.session",
        "select * from auth.organization",
        "select * from auth.invite",
        "select * from auth.former",
        "select * from auth.oauth_consent",
        "select * from auth.jwks",
        "create table public.mine (id int)",
        "drop table shop_orders",
        "alter table shop_orders disable row level security",
        "truncate shop_orders",
      ]),
      attempts(process.env.AUTH_DATABASE_URL, [
        "select * from public.shop_orders",
        "create table auth.mine (id int)",
        // Someone is invited or not. Nothing else about it ever changes.
        "update auth.invite set email = email",
        // Nor about who left a store. It goes with the workspace.
        "update auth.former set name = name",
        "delete from auth.former",
        // A key that signs is made once, and only the library reads it.
        "update auth.jwks set private_key = private_key",
        "delete from auth.jwks",
        "delete from public.stores",
      ]),
    ]);
    for (const message of [...asApp, ...asAuth])
      expect(message).toMatch(denied);
  });
});

test("the sign-in connection reaches the auth schema", async () => {
  const { authDb } = await import("@/db/client");
  const { rows } = await authDb.execute(
    sql`select count(*)::int n from auth.organization`,
  );
  expect(rows[0].n).toBeGreaterThan(0);
});
