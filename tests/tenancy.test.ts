import { count, eq, sql } from "drizzle-orm";
import pg from "pg";
import { beforeAll, describe, expect, test, vi } from "vitest";
import { withWorkspace } from "@/db/client";
import {
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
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

// These read the catalogue, so a table added later fails here until it is protected.
describe.concurrent("the database itself", () => {
  test("every public table is protected", async () => {
    const { rows } = await owner.query(`
      select c.relname, c.relrowsecurity rls, c.relforcerowsecurity forced,
        exists(select 1 from pg_policy p where p.polrelid = c.oid) policy,
        exists(select 1 from pg_attribute a
               where a.attrelid = c.oid and a.attname = 'workspace_id' and a.attnotnull) tenant
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind in ('r','p')`);
    expect(rows.length).toBeGreaterThanOrEqual(5);
    expect(
      rows.filter((r) => !(r.rls && r.forced && r.policy && r.tenant)),
    ).toEqual([]);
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
        "create table public.mine (id int)",
        "drop table shop_orders",
        "alter table shop_orders disable row level security",
        "truncate shop_orders",
      ]),
      attempts(process.env.AUTH_DATABASE_URL, [
        "select * from public.shop_orders",
        "create table auth.mine (id int)",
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
