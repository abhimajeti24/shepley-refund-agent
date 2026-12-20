import { asc } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import {
  cases,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { applyProposal, type Proposal } from "@/shop/actions";
import { bareWorkspace } from "./helpers/db";

const now = new Date("2026-12-18T09:00:00Z");
type Status = "processing" | "in_transit" | "delivered" | "cancelled";
type Setup = {
  status?: Status;
  refundedCents?: number;
  state?: "working" | "waiting" | "closed";
  /** Null for a sender who matches no customer. */
  customerId?: string | null;
};

/**
 * Two customers. c1 has order 10001: two stoves at $39 and a $24 hat, $102 in
 * all. c2 has order 10002. The case belongs to c1.
 */
async function shop({
  status = "delivered",
  refundedCents = 0,
  state = "working",
  customerId = "c1",
}: Setup = {}) {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    await tx.insert(shopCustomers).values(
      ["c1", "c2"].map((id) => ({
        workspaceId: ws,
        id,
        name: id,
        email: `${id}@example.com`,
        createdAt: now,
      })),
    );
    await tx.insert(shopProducts).values(
      [
        { id: "stove", priceCents: 3900 },
        { id: "hat", priceCents: 2400 },
      ].map((p) => ({
        ...p,
        workspaceId: ws,
        sku: p.id,
        name: p.id,
        category: "x",
      })),
    );
    const order = {
      workspaceId: ws,
      status,
      refundedCents,
      totalCents: 10200,
      cardLast4: "4242",
      orderedAt: now,
    };
    await tx.insert(shopOrders).values([
      { ...order, id: "o1", number: 10001, customerId: "c1" },
      { ...order, id: "o2", number: 10002, customerId: "c2" },
    ]);
    await tx.insert(shopOrderLines).values(
      ["o1", "o2"].flatMap((orderId) => [
        {
          workspaceId: ws,
          id: `${orderId}-stove`,
          orderId,
          productId: "stove",
          quantity: 2,
          unitCents: 3900,
        },
        {
          workspaceId: ws,
          id: `${orderId}-hat`,
          orderId,
          productId: "hat",
          quantity: 1,
          unitCents: 2400,
        },
      ]),
    );
    await tx.insert(cases).values({
      workspaceId: ws,
      id: "case1",
      customerId,
      fromEmail: "c1@example.com",
      subject: "Help",
      message: "Please help.",
      state,
    });
  });
  return ws;
}

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const apply = (ws: string, change: Partial<Proposal> = {}, caseId = "case1") =>
  withWorkspace(ws, (tx) =>
    applyProposal(tx, caseId, { ...refundHat, ...change }, now),
  );
const look = (ws: string) =>
  withWorkspace(ws, async (tx) => ({
    orders: await tx
      .select({ status: shopOrders.status, refunded: shopOrders.refundedCents })
      .from(shopOrders)
      .orderBy(asc(shopOrders.number)),
    actions: await tx
      .select({
        caseId: shopActions.caseId,
        orderId: shopActions.orderId,
        kind: shopActions.kind,
        amountCents: shopActions.amountCents,
        lines: shopActions.lines,
        createdAt: shopActions.createdAt,
      })
      .from(shopActions),
    cases: await tx
      .select({ id: cases.id, state: cases.state, reply: cases.reply })
      .from(cases)
      .orderBy(asc(cases.id)),
  }));
/** Another message from c1, so a second action is possible. */
const secondCase = (ws: string) =>
  withWorkspace(ws, (tx) =>
    tx.insert(cases).values({
      workspaceId: ws,
      id: "case2",
      customerId: "c1",
      fromEmail: "c1@example.com",
      subject: "Again",
      message: "Again.",
      state: "working",
    }),
  );

type Refusal = [
  name: string,
  setup: Setup,
  change: Partial<Proposal>,
  problem: RegExp,
];
const refusals: Refusal[] = [
  ["a closed case", { state: "closed" }, {}, /^This case is already closed/],
  ["a waiting case", { state: "waiting" }, {}, /^This case is already waiting/],
  ["an order that does not exist", {}, { orderNumber: 99 }, /^No such order/],
  [
    "a number no order could have",
    {},
    { orderNumber: 99_999_999_999 },
    /^No such order/,
  ],
  [
    "any order, for an unknown sender",
    { customerId: null },
    {},
    /^No such order/,
  ],
  [
    "a line from another order",
    {},
    { lines: [{ lineId: "o2-hat", quantity: 1 }] },
    /^Line/,
  ],
  [
    "three of an item bought twice",
    {},
    { lines: [{ lineId: "o1-stove", quantity: 3 }], amountCents: 10200 },
    /^Line/,
  ],
  [
    "the same line named twice to get past its quantity",
    {},
    {
      lines: [
        { lineId: "o1-hat", quantity: 1 },
        { lineId: "o1-hat", quantity: 1 },
      ],
    },
    /^Line/,
  ],
  [
    "a quantity of zero",
    {},
    { lines: [{ lineId: "o1-hat", quantity: 0 }] },
    /^Line/,
  ],
  [
    "a negative quantity",
    {},
    { lines: [{ lineId: "o1-hat", quantity: -1 }] },
    /^Line/,
  ],
  [
    "a replacement from a cancelled order",
    { status: "cancelled" },
    { action: "replacement", amountCents: null },
    /^Line/,
  ],
  [
    "more than is left to refund",
    { refundedCents: 8000 },
    { amountCents: 2400 },
    /^Amount/,
  ],
  ["a refund of nothing", {}, { amountCents: 0 }, /^Amount/],
  ["a negative refund", {}, { amountCents: -500 }, /^Amount/],
  [
    "cancelling for part of the money",
    { status: "processing" },
    { action: "cancel_order", lines: [], amountCents: 2400 },
    /^Amount/,
  ],
  [
    "store credit above the order total",
    {},
    { action: "store_credit", lines: [], amountCents: 10201 },
    /^Amount/,
  ],
  [
    "cancelling a parcel on its way",
    { status: "in_transit" },
    { action: "cancel_order", lines: [], amountCents: 10200 },
    /^Already shipped/,
  ],
  [
    "a return label before delivery",
    { status: "in_transit" },
    { action: "return_label", amountCents: null },
    /^Not delivered/,
  ],
  ["no order number", {}, { orderNumber: null }, /^Missing/],
  ["a refund with no items", {}, { lines: [] }, /^Missing/],
  ["a refund with no amount", {}, { amountCents: null }, /^Missing/],
  [
    "a return label with no items",
    {},
    { action: "return_label", lines: [], amountCents: null },
    /^Missing/,
  ],
  [
    "no reply to the customer",
    {},
    { action: "reply_only", orderNumber: null, lines: [], reply: "  " },
    /^Missing/,
  ],
];

describe.concurrent("what a shop's own system would refuse", () => {
  test.for(refusals)("%s", async ([, setup, change, problem]) => {
    const ws = await shop(setup);
    const before = await look(ws);
    const result = await apply(ws, change);
    expect(result).toEqual({
      ok: false,
      problem: expect.stringMatching(problem),
    });
    const after = await look(ws);
    expect(after).toEqual(before);
    expect(after.actions).toEqual([]);
  });

  test("the model cannot point at another customer's order", async () => {
    const ws = await shop();
    const before = await look(ws);
    const foreign = await apply(ws, {
      orderNumber: 10002,
      lines: [{ lineId: "o2-hat", quantity: 1 }],
    });
    const missing = await apply(ws, { orderNumber: 10003 });
    expect(foreign).toEqual({
      ok: false,
      problem: expect.stringMatching(/^No such order/),
    });
    expect(JSON.stringify(foreign).replace("10002", "#")).toBe(
      JSON.stringify(missing).replace("10003", "#"),
    );
    expect(await look(ws)).toEqual(before);
  });

  test("an item refunded or replaced before has nothing left", async () => {
    const ws = await shop();
    expect(await apply(ws)).toEqual({ ok: true });
    await secondCase(ws);
    const again = await apply(
      ws,
      { action: "replacement", amountCents: null },
      "case2",
    );
    expect(again).toEqual({
      ok: false,
      problem: expect.stringMatching(/^Line/),
    });
    expect((await look(ws)).actions).toHaveLength(1);
  });
});

describe.concurrent("what it carries out", () => {
  const order2 = { status: "delivered", refunded: 0 };

  test("a refund moves refunded_cents, closes the case and stores the reply", async () => {
    const ws = await shop();
    expect(await apply(ws)).toEqual({ ok: true });
    expect(await look(ws)).toEqual({
      orders: [{ status: "delivered", refunded: 2400 }, order2],
      actions: [
        {
          caseId: "case1",
          orderId: "o1",
          kind: "refund",
          amountCents: 2400,
          lines: [{ lineId: "o1-hat", quantity: 1 }],
          createdAt: now,
        },
      ],
      cases: [
        { id: "case1", state: "closed", reply: "Your refund is on its way." },
      ],
    });
  });

  test("one of two, then the other, then no more", async () => {
    const ws = await shop();
    const oneStove = {
      lines: [{ lineId: "o1-stove", quantity: 1 }],
      amountCents: 3900,
    };
    expect(await apply(ws, oneStove)).toEqual({ ok: true });
    await secondCase(ws);
    expect(
      await apply(
        ws,
        { lines: [{ lineId: "o1-stove", quantity: 2 }], amountCents: 7800 },
        "case2",
      ),
    ).toMatchObject({ ok: false });
    expect(await apply(ws, oneStove, "case2")).toEqual({ ok: true });
    expect((await look(ws)).orders[0].refunded).toBe(7800);
  });

  test("a cancel sets status cancelled and refunds everything", async () => {
    const ws = await shop({ status: "processing" });
    expect(
      await apply(ws, {
        action: "cancel_order",
        lines: [],
        amountCents: 10200,
      }),
    ).toEqual({ ok: true });
    const after = await look(ws);
    expect(after.orders).toEqual([
      { status: "cancelled", refunded: 10200 },
      { status: "processing", refunded: 0 },
    ]);
    expect(after.actions).toMatchObject([
      { kind: "cancel_order", amountCents: 10200, lines: [] },
    ]);
  });

  test.for([
    ["store_credit", { lines: [], amountCents: 1000 }],
    ["replacement", { amountCents: null }],
    ["return_label", { amountCents: null }],
  ] as const)("%s is recorded and leaves the order alone", async ([
    action,
    parts,
  ]) => {
    const ws = await shop();
    const proposal = { ...refundHat, ...parts };
    expect(
      await apply(ws, { action, ...parts, lines: [...proposal.lines] }),
    ).toEqual({ ok: true });
    const after = await look(ws);
    expect(after.orders[0]).toEqual({ status: "delivered", refunded: 0 });
    expect(after.actions).toMatchObject([
      {
        kind: action,
        amountCents: parts.amountCents,
        lines: proposal.lines,
      },
    ]);
    expect(after.cases[0].state).toBe("closed");
  });

  test("reply_only closes the case and changes nothing in the shop", async () => {
    const ws = await shop({ customerId: null });
    const before = await look(ws);
    expect(
      await apply(ws, {
        action: "reply_only",
        orderNumber: null,
        lines: [],
        amountCents: null,
        reply: "Which order is this about?",
      }),
    ).toEqual({ ok: true });
    expect(await look(ws)).toEqual({
      ...before,
      cases: [
        { id: "case1", state: "closed", reply: "Which order is this about?" },
      ],
    });
  });

  test("two proposals at the same moment: one wins", async () => {
    const ws = await shop();
    const results = await Promise.all([apply(ws), apply(ws)]);
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual({
      ok: false,
      problem: expect.stringMatching(/^This case is already closed/),
    });
    const after = await look(ws);
    expect(after.actions).toHaveLength(1);
    expect(after.orders[0].refunded).toBe(2400);
  });

  test("two cases for the same item at the same moment: one wins", async () => {
    const ws = await shop();
    await secondCase(ws);
    const results = await Promise.all([apply(ws), apply(ws, {}, "case2")]);
    expect(results.filter((r) => r.ok)).toHaveLength(1);
    expect((await look(ws)).orders[0].refunded).toBe(2400);
  });
});
