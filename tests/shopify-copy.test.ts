import { inspect } from "node:util";
import { eq, sql } from "drizzle-orm";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { openCase } from "@/agent/cases";
import { runTool } from "@/agent/tools";
import { Desk } from "@/app/(app)/asks/keys";
import { AskView } from "@/app/(app)/asks/screen";
import OrderPage from "@/app/(app)/shop/[number]/page";
import { type Facts, openAsk } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import { askWords } from "@/asks/words";
import { withWorkspace } from "@/db/client";
import { cases, shopActions, shopOrders } from "@/db/schema";
import {
  checkProposal,
  type Proposal,
  saveProposal,
  settledLines,
} from "@/shop/actions";
import { possible } from "@/shop/left";
import { removed } from "@/shopify/access";
import { ShopifyDenied, ShopifyDown, ShopifyGone } from "@/shopify/calls";
import { copyFor } from "@/shopify/copy";
import { refundAtShopify, WORDS } from "../e2e/shopify-stand-in";
import { newEmail, signIn } from "./helpers/auth";
import { owner } from "./helpers/db";
import { shop as sampleShop } from "./helpers/shop";
import { amount, orderAtShopify } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
// What Next.js gives a page.
let asker = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asker }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
}));

/** All that was logged, and every error that a call gave. */
let printed: unknown[];
beforeEach(() => {
  printed = [];
  for (const how of ["error", "warn", "info", "log"] as const)
    vi.spyOn(console, how).mockImplementation((...line) => {
      printed.push(line);
    });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  const text = inspect(printed, { depth: 9 });
  for (const secret of [WORDS, "mara", "Mara", "shpat_", "tent", "4242", "UPS"])
    expect(text.includes(secret), `prints ${secret}`).toBe(false);
});
afterAll(() => shopify.close());

type Shop = Awaited<ReturnType<typeof shopify.ready>>;
type Order = ReturnType<typeof orderAtShopify>;
const errorOf = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(Error);
  printed.push(error);
  return error as Error;
};
const ticketFrom = ({ workspaceId }: Shop, fromEmail: string) =>
  withWorkspace(workspaceId, (tx) =>
    openCase(tx, { fromEmail, subject: "Torn", message: "It came torn." }),
  );
/** A connected store with these orders, and a ticket of who placed them. */
async function store(...orders: Order[]) {
  const shop = await shopify.ready();
  shop.it.orders = orders;
  shop.it.calls = [];
  // Nobody types an address as Shopify keeps it.
  const caseId = await ticketFrom(shop, "MARA@Example.com");
  const { workspaceId } = shop;
  return {
    ...shop,
    caseId,
    copy: (maxAgeMs?: number) => copyFor(workspaceId, caseId, maxAgeMs),
  };
}
const customerOf = async ({ workspaceId }: Shop, caseId: string) =>
  (
    await owner.query(
      "select customer_id from cases where workspace_id = $1 and id = $2",
      [workspaceId, caseId],
    )
  ).rows[0].customer_id;

const tables = [
  "shop_customers",
  "shop_products",
  "shop_orders",
  "shop_order_lines",
  "shop_shipments",
  "shop_actions",
] as const;
/** Every row of the shop as the database holds it, but for when it was copied. */
async function rowsIn({ workspaceId }: { workspaceId: string }) {
  const all = await Promise.all(
    tables.map(async (table) => {
      const { rows } = await owner.query(
        `select * from ${table} where workspace_id = $1 order by id`,
        [workspaceId],
      );
      return [
        table,
        rows.map(({ workspace_id: _, copied_at: __, ...row }) => row),
      ] as const;
    }),
  );
  return Object.fromEntries(all) as Record<
    (typeof tables)[number],
    Record<string, unknown>[]
  >;
}
const hidden = async (shop: Shop) =>
  Object.fromEntries(
    (await rowsIn(shop)).shop_orders.map((o) => [o.number, o.hidden]),
  );
/** Staff refund this much of an order in Shopify, for these hats. */
function refundAt(order: Order, text: string, hats = 0, payment = "SUCCESS") {
  if (payment === "SUCCESS") {
    order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    order.totalRefundedSet = amount(text);
  }
  order.refunds.push(
    refundAtShopify(
      order.number * 10 + order.refunds.length,
      text,
      [payment],
      hats ? [{ lineId: `${order.number}02`, quantity: hats }] : [],
    ),
  );
}

describe("the first copy", () => {
  test("sets the customer, and stores what a ticket needs", async () => {
    const [newest, older] = [orderAtShopify(1007), orderAtShopify(1003)];
    older.processedAt = "2026-11-01T10:00:00Z";
    older.lineItems.nodes[0].name = "Its name last year";
    refundAt(older, "23.33", 1);
    const s = await store(newest, older);
    expect(await customerOf(s, s.caseId)).toBeNull();
    const before = Date.now();
    expect(await s.copy()).toBe("copied");
    expect(s.it.calls).toEqual(["Sender", "OneOrder", "OneOrder"]);

    expect(await customerOf(s, s.caseId)).toBe("1");
    const rows = await rowsIn(s);
    expect(rows.shop_customers).toEqual([
      {
        id: "1",
        name: "Mara Example",
        email: "mara@example.com",
        created_at: new Date("2025-02-01T08:00:00Z"),
      },
    ]);
    expect(rows.shop_orders).toEqual([
      expect.objectContaining({ number: 1003, refunded_cents: 2333 }),
      {
        id: "100700",
        number: 1007,
        customer_id: "1",
        status: "delivered",
        total_cents: 14886,
        refunded_cents: 0,
        card_last4: "4242",
        payment_ref: null,
        ordered_at: new Date("2026-12-01T10:00:00Z"),
        misfit: null,
        hidden: false,
      },
    ]);
    // Both orders have the same two products, and the newest one's names count.
    expect(rows.shop_products.map((p) => [p.id, p.name])).toEqual([
      ["501", "Scar tent - Green"],
      ["502", "Wool hat"],
    ]);
    expect(rows.shop_order_lines).toHaveLength(4);
    expect(rows.shop_shipments).toHaveLength(2);
    expect(rows.shop_actions).toEqual([
      {
        id: "10030",
        case_id: null,
        order_id: "100300",
        kind: "refund",
        amount_cents: 2333,
        lines: [{ lineId: "100302", quantity: 1 }],
        execution_id: null,
        same_as: null,
        created_at: new Date("2026-12-12T09:00:00Z"),
      },
    ]);
    const { rows: at } = await owner.query(
      "select copied_at from shop_customers where workspace_id = $1",
      [s.workspaceId],
    );
    // This computer's clock and the database's are one in the tests.
    expect(+at[0].copied_at).toBeGreaterThanOrEqual(before - 50);
    expect(+at[0].copied_at).toBeLessThanOrEqual(Date.now());
  });

  test("a sample shop asks nobody", async () => {
    const workspaceId = await sampleShop();
    const before = await rowsIn({ workspaceId });
    const fetched = vi.spyOn(globalThis, "fetch");
    expect(await copyFor(workspaceId, "case1")).toBe("sample");
    expect(fetched).not.toHaveBeenCalled();
    expect(await rowsIn({ workspaceId })).toEqual(before);
  });

  test("a case that is not there", async () => {
    const s = await store();
    const error = await errorOf(copyFor(s.workspaceId, "case_none"));
    expect(error.message).toMatch(/no such case/);
    expect(s.it.calls).toEqual([]);
  });

  test("an order the shop refunded itself goes when its customer does, and a later ticket brings back what Shopify still shows", async () => {
    const order = orderAtShopify();
    refundAt(order, "23.33", 1);
    const s = await store(order);
    await s.copy();
    const before = await rowsIn(s);
    expect(before.shop_actions).toHaveLength(1);
    await owner.query(
      "update cases set state = 'closed', created_at = now() - interval '91 days' where id = $1",
      [s.caseId],
    );
    const { rows } = await withWorkspace(s.workspaceId, (tx) =>
      tx.execute(sql`select blank_case(${s.caseId}) as done`),
    );
    expect(rows).toEqual([{ done: true }]);
    const gone = await rowsIn(s);
    expect([gone.shop_orders, gone.shop_actions]).toEqual([[], []]);

    const again = await ticketFrom(s, "mara@example.com");
    expect(await copyFor(s.workspaceId, again)).toBe("copied");
    expect(await rowsIn(s)).toEqual(before);
  });

  test("a case whose customer's words were deleted asks nobody", async () => {
    const s = await store(orderAtShopify());
    await owner.query("update cases set blanked_at = now() where id = $1", [
      s.caseId,
    ]);
    expect((await errorOf(s.copy())).message).toMatch(/no such case/);
    expect(s.it.calls).toEqual([]);
  });

  test("one that is young enough is not made again", async () => {
    const s = await store(orderAtShopify());
    expect(await s.copy(60_000)).toBe("copied");
    s.it.calls = [];
    expect(await s.copy(60_000)).toBe("fresh");
    expect(s.it.calls).toEqual([]);
    // Another ticket of the same person finds it too.
    const other = await ticketFrom(s, "mara@example.com");
    expect(await copyFor(s.workspaceId, other, 60_000)).toBe("fresh");
    await owner.query(
      "update shop_customers set copied_at = now() - interval '61 seconds' where workspace_id = $1",
      [s.workspaceId],
    );
    expect(await s.copy(60_000)).toBe("copied");
    // Without an age it is always made.
    expect(await s.copy()).toBe("copied");
  });

  test("someone without an order", async () => {
    const s = await store();
    expect(await s.copy()).toBe("copied");
    expect(await customerOf(s, s.caseId)).toBe("1");
    expect((await rowsIn(s)).shop_orders).toEqual([]);
  });
});

describe("a later copy", () => {
  test("changes nothing, but what changed", async () => {
    const [one, two] = [orderAtShopify(1007), orderAtShopify(1008)];
    Object.assign(one.fulfillments[0], {
      displayStatus: "IN_TRANSIT",
      deliveredAt: null,
    });
    const s = await store(one, two);
    await s.copy();
    const first = await rowsIn(s);
    await s.copy();
    expect(await rowsIn(s)).toEqual(first);

    Object.assign(one.fulfillments[0], {
      displayStatus: "DELIVERED",
      deliveredAt: "2026-12-11T15:00:00Z",
    });
    one.fulfillments[0].trackingInfo = [{ company: "DHL" }];
    refundAt(one, "23.33", 1);
    one.lineItems.nodes[0].variant = {
      id: "gid://shopify/ProductVariant/501",
      price: "50.00",
    };
    s.it.customers[0].name = "Mara E.";
    await s.copy();
    const second = await rowsIn(s);
    const changed = structuredClone(first);
    changed.shop_customers[0].name = "Mara E.";
    Object.assign(changed.shop_orders[0], {
      status: "delivered",
      refunded_cents: 2333,
    });
    changed.shop_order_lines[0].today_cents = 5400;
    Object.assign(changed.shop_shipments[0], {
      carrier: "DHL",
      delivered_at: new Date("2026-12-11T15:00:00Z"),
    });
    expect({ ...second, shop_actions: [] }).toEqual(changed);
    expect(second.shop_actions).toMatchObject([{ order_id: "100700" }]);
  });

  test("a parcel that was cancelled, and an item that is gone, leave no row", async () => {
    const order = orderAtShopify();
    const s = await store(order);
    await s.copy();
    order.fulfillments[0].status = "CANCELLED";
    order.lineItems.nodes.pop();
    await s.copy();
    const rows = await rowsIn(s);
    expect(rows.shop_shipments).toEqual([]);
    expect(rows.shop_order_lines.map((l) => l.id)).toEqual(["100701"]);
    expect(rows.shop_orders).toMatchObject([{ status: "processing" }]);
  });

  test("an order that is gone is hidden, and comes back when it returns", async () => {
    const [one, two] = [orderAtShopify(1007), orderAtShopify(1008)];
    const s = await store(one, two);
    await s.copy();
    expect(await hidden(s)).toEqual({ 1007: false, 1008: false });
    const before = await rowsIn(s);
    s.it.orders = [two];
    await s.copy();
    expect(await hidden(s)).toEqual({ 1007: true, 1008: false });
    s.it.orders = [];
    await s.copy();
    expect(await hidden(s)).toEqual({ 1007: true, 1008: true });
    s.it.orders = [one, two];
    await s.copy();
    expect(await rowsIn(s)).toEqual(before);
  });

  test("an order that goes between the two questions is hidden too", async () => {
    const [one, two] = [orderAtShopify(1007), orderAtShopify(1008)];
    const s = await store(one, two);
    await s.copy();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...call: Parameters<typeof fetch>) => {
      const answer = await real(...call);
      s.it.orders = [two];
      return answer;
    });
    await s.copy();
    expect(await hidden(s)).toEqual({ 1007: true, 1008: false });
  });

  test("only the 20 newest are there", async () => {
    const orders = Array.from({ length: 21 }, (_, i) => {
      const order = orderAtShopify(1001 + i);
      order.processedAt = new Date(Date.UTC(2026, 10, 1 + i)).toISOString();
      return order;
    });
    const newest = orders.pop() as Order;
    const s = await store(...orders);
    await s.copy();
    expect(Object.values(await hidden(s))).toEqual(Array(20).fill(false));
    s.it.orders = [...orders, newest];
    await s.copy();
    expect(await hidden(s)).toMatchObject({
      1001: true,
      1002: false,
      1021: false,
    });
  });

  test("a refund made by hand is there once, however often it is copied", async () => {
    const order = orderAtShopify();
    const s = await store(order);
    await s.copy();
    refundAt(order, "5.00");
    for (let i = 0; i < 3; i++) await s.copy();
    const [refund] = order.refunds;
    refundAt(order, "7.00");
    order.refunds[1].totalRefundedSet = amount("2.00");
    for (let i = 0; i < 2; i++) await s.copy();
    const rows = await rowsIn(s);
    expect(rows.shop_actions.map((a) => a.amount_cents)).toEqual([500, 200]);
    expect(rows.shop_orders).toMatchObject([{ refunded_cents: 700 }]);
    expect(refund.id).toMatch(/10070$/);
  });

  test("a refund is there once its money went back, and not before", async () => {
    const order = orderAtShopify();
    refundAt(order, "23.33", 1, "PENDING");
    const s = await store(order);
    const now = async () => {
      await s.copy();
      const { shop_orders, shop_actions } = await rowsIn(s);
      return [shop_orders[0].misfit, shop_actions.map((a) => a.id)];
    };
    expect(await now()).toEqual([["refund_open"], []]);
    const settled = () =>
      withWorkspace(s.workspaceId, (tx) => settledLines(tx, "100700"));
    expect(await settled()).toEqual(new Map());
    // The crew gets no order that does not fit, by either of its tools.
    for (const [name, input] of [
      ["list_orders", {}],
      ["get_order", { orderNumber: 1007 }],
    ] as const)
      await expect(tool(s.workspaceId, s.caseId, name, input)).rejects.toThrow(
        /does not fit/,
      );
    // It goes through.
    order.refunds = [];
    refundAt(order, "23.33", 1);
    expect(await now()).toEqual([null, ["10070"]]);
    expect(await now()).toEqual([null, ["10070"]]);
    // Another one fails, and staff make it again.
    refundAt(order, "23.33", 1, "FAILURE");
    refundAt(order, "23.33", 1);
    order.totalRefundedSet = amount("46.66");
    expect(await now()).toEqual([["refund_open"], ["10070", "10072"]]);
    expect(await settled()).toEqual(new Map([["100702", 2]]));
  });
});

describe("whose orders", () => {
  test("nobody in Shopify has this address: the case has no customer, and nothing else changes", async () => {
    const s = await store(orderAtShopify());
    await s.copy();
    // Whoever it was still exists, with another address and another case.
    const other = await ticketFrom(s, "mara@example.com");
    const copiedAt = async () =>
      (
        await owner.query(
          "select copied_at from shop_customers where workspace_id = $1",
          [s.workspaceId],
        )
      ).rows;
    const before = [await rowsIn(s), await copiedAt()];
    s.it.customers = [{ email: "new-address@example.com" }];
    expect(await s.copy()).toBe("copied");
    expect(await customerOf(s, s.caseId)).toBeNull();
    expect([await rowsIn(s), await copiedAt()]).toEqual(before);
    expect(await customerOf(s, other)).toBe("1");
    // And once more, now that the case has no customer.
    expect(await s.copy(60_000)).toBe("copied");
    expect(await customerOf(s, s.caseId)).toBeNull();
    s.it.customers = [{ email: "mara@example.com" }];
    await s.copy();
    expect(await customerOf(s, s.caseId)).toBe("1");
  });

  test("an address that is another customer's now leads to that one's orders", async () => {
    const [hers, his] = [orderAtShopify(1007), orderAtShopify(1008)];
    const s = await store(hers, his);
    s.it.customers = [
      { email: "mara@example.com" },
      { email: "tom@example.com" },
    ];
    Object.assign(hers, { email: "mara@example.com" });
    Object.assign(his, { email: "tom@example.com" });
    await s.copy();
    expect(await hidden(s)).toEqual({ 1007: false });
    s.it.customers = [
      { email: "tom@example.com" },
      { email: "mara@example.com" },
    ];
    await s.copy();
    expect(await customerOf(s, s.caseId)).toBe("2");
    const { shop_orders } = await rowsIn(s);
    expect(shop_orders).toMatchObject([{ number: 1007, customer_id: "2" }]);
  });

  test("another workspace sees none of it, and another store's copy leaves it alone", async () => {
    const [a, b] = [
      await store(orderAtShopify(1007)),
      await store(orderAtShopify(1007), orderAtShopify(1008)),
    ];
    await a.copy();
    const before = await rowsIn(a);
    const seen = (shop: Shop) =>
      withWorkspace(shop.workspaceId, (tx) => tx.$count(shopOrders));
    expect([await seen(a), await seen(b)]).toEqual([1, 0]);
    await b.copy();
    b.it.orders = [];
    await b.copy();
    expect([await seen(a), await seen(b)]).toEqual([1, 2]);
    expect(await rowsIn(a)).toEqual(before);
    // A case of the one is no case of the other.
    await errorOf(copyFor(b.workspaceId, a.caseId));
  });
});

/** Holds the answer to the next call of this name, with what Shopify said then. */
function holdNext(name: string) {
  const real = globalThis.fetch;
  let letGo = () => {};
  const free = new Promise<void>((ok) => {
    letGo = ok;
  });
  let arrived = () => {};
  const held = new Promise<void>((ok) => {
    arrived = ok;
  });
  let done = false;
  vi.stubGlobal("fetch", async (...call: Parameters<typeof fetch>) => {
    const answer = await real(...call);
    if (!done && `${call[1]?.body}`.includes(`query ${name}`)) {
      done = true;
      arrived();
      await free;
    }
    return answer;
  });
  return { held, letGo: () => letGo() };
}

describe("several at once", () => {
  test("one that began earlier does not overwrite a later one", async () => {
    const order = orderAtShopify();
    const s = await store(order);
    const other = await ticketFrom(s, "mara@example.com");
    const { held, letGo } = holdNext("OneOrder");
    const early = s.copy();
    await held;
    order.fulfillments = [];
    await copyFor(s.workspaceId, other);
    const later = await rowsIn(s);
    expect(later.shop_orders).toMatchObject([{ status: "processing" }]);
    letGo();
    expect(await early).toBe("copied");
    expect(await rowsIn(s)).toEqual(later);
    // Its own case has its customer all the same.
    expect(await customerOf(s, s.caseId)).toBe("1");
  });

  test("nor does an earlier one that found nobody", async () => {
    const s = await store(orderAtShopify());
    await s.copy();
    const { held, letGo } = holdNext("Sender");
    s.it.customers = [];
    const early = s.copy();
    await held;
    s.it.customers = [{ email: "mara@example.com" }];
    await s.copy();
    letGo();
    await early;
    expect(await customerOf(s, s.caseId)).toBe("1");
    expect(await hidden(s)).toEqual({ 1007: false });
    // Nor when the later one found somebody else.
    vi.unstubAllGlobals();
    const again = holdNext("Sender");
    s.it.customers = [];
    const nobody = s.copy();
    await again.held;
    s.it.customers = [
      { email: "tom@example.com" },
      { email: "mara@example.com" },
    ];
    await s.copy();
    again.letGo();
    await nobody;
    expect(await customerOf(s, s.caseId)).toBe("2");
  });

  test("a customer whose old case is blanked right after a look at them keeps their name for the new case", async () => {
    const s = await store(orderAtShopify());
    const next = await ticketFrom(s, "mara@example.com");
    const { held, letGo } = holdNext("OneOrder");
    const early = copyFor(s.workspaceId, next);
    await held;
    // A later copy is stored first, so the early one writes no customer.
    await s.copy();
    await owner.query(
      "update cases set state = 'closed', created_at = now() - interval '91 days' where id = $1",
      [s.caseId],
    );
    /** Until this many wait for that connection. */
    const waiting = (pid: number) =>
      vi.waitFor(async () => {
        const { rowCount } = await owner.query(
          "select from pg_stat_activity where $1 = any (pg_blocking_pids(pid))",
          [pid],
        );
        expect(rowCount).toBe(1);
      }, 10_000);
    // Whoever holds the new case stops the copy between its look and its next step.
    let blanking: Promise<unknown> | undefined;
    await owner.connect().then(async (client) => {
      try {
        await client.query("begin");
        await client.query("select from cases where id = $1 for update", [
          next,
        ]);
        const { rows } = await client.query("select pg_backend_pid() pid");
        letGo();
        await waiting(rows[0].pid);
        const [{ pid: copying }] = (
          await owner.query(
            "select pid from pg_stat_activity where $1 = any (pg_blocking_pids(pid))",
            [rows[0].pid],
          )
        ).rows;
        blanking = withWorkspace(s.workspaceId, (tx) =>
          tx.execute(sql`select blank_case(${s.caseId})`),
        );
        // It waits for the copy, or it is through already.
        await Promise.race([blanking, waiting(copying)]);
      } finally {
        await client.query("rollback");
        client.release();
      }
    });
    await Promise.all([early, blanking]);
    expect(await customerOf(s, next)).toBe("1");
    const { shop_customers, shop_orders } = await rowsIn(s);
    expect(shop_customers).toMatchObject([
      { id: "1", name: "Mara Example", email: "mara@example.com" },
    ]);
    expect(shop_orders).toHaveLength(1);
  });

  test("two of one case, and many of several people with the same products, all end the same", async () => {
    const orders = Array.from({ length: 12 }, (_, i) => {
      const order = orderAtShopify(1001 + i);
      const email = `person-${i % 6}@example.com`;
      // Each in an order of its own, so that two could wait for each other.
      if (i % 2) order.lineItems.nodes.reverse();
      return Object.assign(order, { email });
    });
    const s = await store(...orders);
    s.it.customers = Array.from({ length: 6 }, (_, i) => ({
      email: `person-${i}@example.com`,
    }));
    const ids = await Promise.all(
      s.it.customers.map(({ email }) => ticketFrom(s, `${email}`)),
    );
    const all = () =>
      Promise.all(
        [...ids, ...ids].map((caseId) => copyFor(s.workspaceId, caseId)),
      );
    expect(await all()).toEqual(Array(12).fill("copied"));
    const rows = await rowsIn(s);
    expect(rows.shop_orders).toHaveLength(12);
    expect(rows.shop_order_lines).toHaveLength(24);
    for (let i = 0; i < 3; i++) await all();
    expect(await rowsIn(s)).toEqual(rows);
  });

  test("Shopify gets five questions at a time, and 20 seconds for all of them", async () => {
    const s = await store(
      ...Array.from({ length: 12 }, (_, i) => orderAtShopify(1001 + i)),
    );
    const timeout = vi.spyOn(AbortSignal, "timeout");
    const real = globalThis.fetch;
    let [now, most] = [0, 0];
    vi.stubGlobal("fetch", async (...call: Parameters<typeof fetch>) => {
      now++;
      most = Math.max(most, now);
      const answer = await real(...call);
      now--;
      return answer;
    });
    await s.copy();
    expect(s.it.calls).toHaveLength(13);
    expect(most).toBe(5);
    expect(timeout.mock.calls.filter(([ms]) => ms === 20_000)).toHaveLength(1);
    // And no more than that.
    timeout.mockImplementation((ms) =>
      ms === 20_000 ? AbortSignal.abort() : new AbortController().signal,
    );
    const before = await rowsIn(s);
    expect(await errorOf(s.copy())).toBeInstanceOf(ShopifyDown);
    expect(await rowsIn(s)).toEqual(before);
  });

  test("no connection to the database waits for Shopify", async () => {
    const s = await store(orderAtShopify());
    const shops = await Promise.all(
      Array.from({ length: 6 }, () => store(orderAtShopify())),
    );
    for (const { it } of shops) it.waits = true;
    // More than the app has connections.
    const copies = shops.map((shop) => shop.copy());
    await vi.waitFor(
      () =>
        expect(shops.map(({ it }) => it.calls)).toEqual(
          Array(6).fill(["Sender"]),
        ),
      10_000,
    );
    const began = Date.now();
    await s.copy();
    expect(Date.now() - began).toBeLessThan(2_000);
    for (const { it } of shops) it.waits = false;
    await Promise.all(copies);
  });
});

describe("when it cannot be copied, nothing changes and the reason is told", () => {
  async function after(
    break_: (s: Awaited<ReturnType<typeof store>>) => unknown,
  ) {
    const order = orderAtShopify();
    const s = await store(order);
    await s.copy();
    const before = await rowsIn(s);
    refundAt(order, "5.00");
    await break_(s);
    const error = await errorOf(s.copy());
    expect(await rowsIn(s)).toEqual(before);
    expect(await customerOf(s, s.caseId)).toBe("1");
    return error;
  }

  test("Shopify does not answer, at first or halfway", async () => {
    expect(
      await after((s) => {
        s.it.next = ["lost"];
      }),
    ).toBeInstanceOf(ShopifyDown);
    expect(
      await after((s) => {
        s.it.next = ["yes", 503];
      }),
    ).toBeInstanceOf(ShopifyDown);
  });

  test("the app was removed, or a permission is missing", async () => {
    expect(
      await after((s) => {
        Object.assign(s.it, { access: [], refresh: [] });
        return removed(s.address, new Date());
      }),
    ).toBeInstanceOf(ShopifyGone);
    expect(
      await after((s) => {
        s.it.denied = ["customerByIdentifier"];
      }),
    ).toBeInstanceOf(ShopifyDenied);
  });

  test("two orders have one number", async () => {
    const error = await after((s) => {
      const twin = structuredClone(s.it.orders[0]) as Order;
      twin.id = "gid://shopify/Order/9";
      twin.lineItems.nodes = [];
      twin.fulfillments = [];
      twin.refunds = [];
      s.it.orders.push(twin);
    });
    expect(error.message).toMatch(/duplicate key.*shop_orders_number/);
  });

  test("an amount is larger than a row can hold", async () => {
    const error = await after((s) => {
      (s.it.orders[0] as Order).totalPriceSet = amount("21474836.48");
    });
    expect(error.message).toMatch(/out of range/);
  });

  test("the store changed its currency", async () => {
    const error = await after((s) => {
      s.it.currency = "INR";
    });
    expect(error.message).toMatch(/currency/);
  });
});

/** What the crew's tools say of this case. */
const tool = (workspaceId: string, caseId: string, name: string, input = {}) =>
  withWorkspace(workspaceId, async (tx) => {
    const { content, isError } = await runTool(
      tx,
      caseId,
      name,
      input,
      new Date("2026-12-20T12:00:00Z"),
    );
    return isError ? content : JSON.parse(content);
  });

describe("what reads the copied orders", () => {
  test("the crew sees one as it sees a sample one", async () => {
    const order = orderAtShopify();
    refundAt(order, "23.33", 1);
    const s = await store(order);
    await s.copy();
    const list = await tool(s.workspaceId, s.caseId, "list_orders");
    const full = await tool(s.workspaceId, s.caseId, "get_order", {
      orderNumber: 1007,
    });
    expect(list).toEqual({
      senderIsCustomer: true,
      orders: [
        {
          orderNumber: 1007,
          status: "delivered",
          orderedOn: "2026-12-01",
          daysSinceOrdered: 19,
          totalCents: 14886,
          refundedCents: 2333,
          items: ["1 x Scar tent - Green", "2 x Wool hat"],
        },
      ],
    });
    expect(full).toEqual({
      orderNumber: 1007,
      status: "delivered",
      orderedOn: "2026-12-01",
      daysSinceOrdered: 19,
      carrier: "UPS",
      dueOn: "2026-12-08",
      daysSinceDue: 12,
      deliveredOn: "2026-12-09",
      daysSinceDelivered: 11,
      deliveredLate: true,
      totalCents: 14886,
      refundedCents: 2333,
      earlierActions: [{ kind: "refund", amountCents: 2333, daysAgo: 8 }],
      lines: [
        {
          lineId: "100701",
          sku: "TENT-1",
          name: "Scar tent - Green",
          quantity: 1,
          paidCents: 9720,
          priceTodayCents: 10800,
          finalSale: false,
          alreadySettled: 0,
        },
        {
          lineId: "100702",
          sku: null,
          name: "Wool hat",
          quantity: 2,
          paidCents: 2333,
          priceTodayCents: 2160,
          finalSale: true,
          alreadySettled: 1,
        },
      ],
    });
    // The same names in the same order as in the sample shop.
    const sample = await sampleShop();
    const same = async (name: string, ours: object, input = {}) => {
      const theirs = await tool(sample, "case1", name, input);
      expect(Object.keys(ours)).toEqual(Object.keys(theirs));
      return theirs;
    };
    const { orders } = await same("list_orders", list);
    expect(Object.keys(list.orders[0])).toEqual(Object.keys(orders[0]));
    const { lines } = await same("get_order", full, { orderNumber: 10001 });
    expect(Object.keys(full.lines[0])).toEqual(Object.keys(lines[0]));
  });

  test("what Shopify does not give is null to the crew", async () => {
    const order = orderAtShopify();
    Object.assign(order.fulfillments[0], {
      trackingInfo: [],
      estimatedDeliveryAt: null,
    });
    order.lineItems.nodes[0].variant = null;
    const s = await store(order);
    await s.copy();
    expect(
      await tool(s.workspaceId, s.caseId, "get_order", { orderNumber: 1007 }),
    ).toMatchObject({
      carrier: null,
      dueOn: null,
      daysSinceDue: null,
      deliveredOn: "2026-12-09",
      deliveredLate: null,
      lines: [{ priceTodayCents: null }, { sku: null }],
    });
  });

  test("nobody tells the crew that a parcel was on time when a date is missing", async () => {
    const order = orderAtShopify();
    const [parcel] = order.fulfillments;
    const s = await store(order);
    const late = async (change: Partial<typeof parcel>) => {
      Object.assign(parcel, change);
      await s.copy();
      const { deliveredLate } = await tool(
        s.workspaceId,
        s.caseId,
        "get_order",
        { orderNumber: 1007 },
      );
      return deliveredLate;
    };
    const [dueAt, cameAt] = [parcel.estimatedDeliveryAt, parcel.deliveredAt];
    expect(await late({})).toBe(true);
    expect(await late({ estimatedDeliveryAt: cameAt })).toBe(false);
    expect(await late({ estimatedDeliveryAt: null })).toBeNull();
    expect(await late({ deliveredAt: null })).toBeNull();
    expect(await late({ estimatedDeliveryAt: dueAt })).toBeNull();
    // It has not come, so it did not come late.
    expect(await late({ displayStatus: "IN_TRANSIT" })).toBe(false);
    expect(await late({ estimatedDeliveryAt: null })).toBe(false);
  });

  const refundHat: Proposal = {
    action: "refund",
    orderNumber: 1007,
    lines: [{ lineId: "100702", quantity: 1 }],
    amountCents: 2333,
    clauses: ["4.1"],
    reply: "Your refund is on its way.",
  };
  const reply: Proposal = {
    ...refundHat,
    action: "reply_only",
    lines: [],
    amountCents: null,
  };
  const check = (s: { workspaceId: string; caseId: string }, p: Proposal) =>
    withWorkspace(s.workspaceId, (tx) => checkProposal(tx, s.caseId, p));

  test("a hidden order is none to the crew and to the shop's rules, and stands last for who chooses one", async () => {
    const [one, two] = [orderAtShopify(1007), orderAtShopify(1008)];
    const s = await store(one, two);
    await s.copy();
    const chosen = () =>
      withWorkspace(s.workspaceId, async (tx) => {
        const { id } = await openAsk(tx, {
          caseId: s.caseId,
          proposalId: null,
          rule: "stuck",
          question: "What now?",
          found: [],
          wouldDo: "",
        });
        const detail = await askDetail(tx, id, true);
        await tx
          .update(cases)
          .set({ state: "working" })
          .where(eq(cases.id, s.caseId));
        return {
          noOrder: detail?.noOrder,
          orders: detail?.orders.map((o) => [o.number, o.facts.hidden]),
          // Of all that Shepley does itself, nothing can be about it.
          refund: detail?.orders.filter((o) => possible(o, "refund")).length,
        };
      });
    expect(await check(s, refundHat)).toEqual({ ok: true });
    expect(await chosen()).toEqual({
      noOrder: null,
      orders: [
        [1008, false],
        [1007, false],
      ],
      refund: 2,
    });
    s.it.orders = [two];
    await s.copy();
    const { orders } = await tool(s.workspaceId, s.caseId, "list_orders");
    expect(orders).toMatchObject([{ orderNumber: 1008 }]);
    expect(
      await tool(s.workspaceId, s.caseId, "get_order", { orderNumber: 1007 }),
    ).toBe("No such order: 1007.");
    expect(await check(s, refundHat)).toEqual({
      ok: false,
      problem: "No such order: 1007.",
    });
    expect(await check(s, reply)).toEqual({ ok: true });
    expect(await chosen()).toEqual({
      noOrder: null,
      orders: [
        [1008, false],
        [1007, true],
      ],
      refund: 1,
    });
    s.it.orders = [];
    await s.copy();
    expect(await chosen()).toEqual({
      noOrder: "Shopify shows no order of this customer from the last 60 days.",
      orders: [
        [1008, true],
        [1007, true],
      ],
      refund: 0,
    });
  });

  test("on an order that does not fit only a reply is possible, and the first reason is told", async () => {
    const order = orderAtShopify();
    order.edited = true;
    order.sourceName = "pos";
    order.totalRefundedSet = amount("200.00");
    const s = await store(order);
    await s.copy();
    expect((await rowsIn(s)).shop_orders).toMatchObject([
      { misfit: ["not_online", "edited", "over_refunded"] },
    ]);
    const actions: Proposal[] = [
      refundHat,
      { ...refundHat, action: "replacement", amountCents: null },
      { ...refundHat, action: "return_label", amountCents: null },
      { ...refundHat, action: "store_credit", lines: [] },
      { ...refundHat, action: "cancel_order", lines: [] },
    ];
    for (const p of actions)
      expect(await check(s, p), p.action).toEqual({
        ok: false,
        problem: "Order 1007 wasn't paid online.",
      });
    expect(await check(s, reply)).toEqual({ ok: true });
  });

  /** What a page says. */
  const words = (page: ReactNode) =>
    renderToStaticMarkup(page)
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  /** An order's page, in words. */
  async function page({ workspaceId }: Shop, number = 1007) {
    const email = newEmail("someone");
    asker = await signIn(email);
    await owner.query(
      `insert into auth.member (id, organization_id, user_id, role, created_at)
       select id, $2, id, 'viewer', now() from auth."user" where email = $1`,
      [email, workspaceId],
    );
    onTestFinished(() => {
      asker = new Headers();
    });
    return words(
      await OrderPage({
        params: Promise.resolve({ number: `${number}` }),
        searchParams: Promise.resolve({}),
      }),
    );
  }

  test("the page of an order says what Shopify does not give", async () => {
    const order = orderAtShopify();
    const s = await store(order);
    await s.copy();
    const whole = await page(s);
    expect(whole).toContain(
      "Ordered 1 Dec 2026 Courier UPS Due 8 Dec 2026 Delivered 9 Dec 2026 1 day late",
    );
    expect(whole).toContain("Card ending 4242");
    expect(whole).toContain("Scar tent - Green TENT-1 $97.20 1 $97.20");
    expect(whole).toContain("Wool hat Final sale $23.33 2 $46.66");
    expect(whole).not.toContain("last copy");

    Object.assign(order.fulfillments[0], {
      trackingInfo: [],
      estimatedDeliveryAt: null,
      deliveredAt: null,
    });
    order.transactions[2].paymentDetails = {};
    await s.copy();
    const missing = await page(s);
    expect(missing).toContain(
      "Courier Not given by Shopify Due Not given by Shopify Delivered Not given by Shopify",
    );
    expect(missing).toContain("Paid online");
    expect(missing).not.toContain("late");
    // Nor that it was paid online when it was not.
    order.displayFinancialStatus = "PENDING";
    await s.copy();
    expect(await page(s)).toContain("Paid with Not paid in full");
    order.sourceName = "pos";
    await s.copy();
    expect(await page(s)).toContain("Paid with Not paid online");

    s.it.orders = [];
    await s.copy();
    expect(await page(s)).toContain(
      "This order was not in the last copy from Shopify.",
    );
  });

  test("a question says when Shopify gives no date, and no card", async () => {
    const order = orderAtShopify();
    const s = await store(order);
    const asked = async () => {
      await s.copy();
      const detail = await withWorkspace(s.workspaceId, async (tx) => {
        const { id: proposalId } = await saveProposal(
          tx,
          s.caseId,
          refundHat,
          "agent",
        );
        const { id } = await openAsk(tx, {
          caseId: s.caseId,
          proposalId,
          rule: "off_record",
          question: "Refund it?",
          found: [],
          wouldDo: "",
        });
        return askDetail(tx, id);
      });
      if (!detail) throw new Error("no such ask");
      return { detail, days: askWords(detail).found[1] };
    };
    const found = async () => (await asked()).days;
    const wouldDo = async () =>
      words(
        createElement(
          Desk,
          {} as { children: ReactNode },
          await AskView({
            detail: (await asked()).detail,
            member: s.admin,
            level: 1,
            next: null,
          }),
        ),
      );
    expect(await wouldDo()).toContain("Refund $23.33 to the card ending 4242");
    order.transactions[2].paymentDetails = null;
    expect(await wouldDo()).toContain(
      "Refund $23.33 to the original payment method",
    );
    expect(await found()).toBe(
      "Due 8 Dec 2026, delivered 9 Dec 2026, 1 day late",
    );
    order.fulfillments[0].estimatedDeliveryAt = null;
    expect(await found()).toBe(
      "Due date not given by Shopify, delivered 9 Dec 2026",
    );
    order.fulfillments[0].deliveredAt = null;
    expect(await found()).toBe(
      "Due date not given by Shopify, delivered on a day Shopify doesn't give",
    );
    order.fulfillments[0].displayStatus = "IN_TRANSIT";
    expect(await found()).toBe(
      "Due date not given by Shopify, not delivered yet",
    );
  });

  test("the facts of a question notice what staff did in Shopify", async () => {
    const order = orderAtShopify();
    const s = await store(order);
    await s.copy();
    const facts = async () => {
      const { factsOf } = await import("@/asks/asks");
      return withWorkspace(
        s.workspaceId,
        (tx): Promise<Facts> => factsOf(tx, s.caseId, 1007),
      );
    };
    const before = await facts();
    refundAt(order, "23.33", 1);
    await s.copy();
    expect(await facts()).toEqual({
      ...before,
      refundedCents: 2333,
      settled: { "100702": 1 },
    });
    expect(
      await withWorkspace(s.workspaceId, (tx) => tx.$count(shopActions)),
    ).toBe(1);
  });
});
