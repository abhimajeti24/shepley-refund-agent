import { asc } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { runTool } from "@/agent/tools";
import { withWorkspace } from "@/db/client";
import { cases, proposals, shopActions, shopOrders } from "@/db/schema";
import { checkProposal, type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { type Setup, shop } from "./helpers/shop";

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const check = (ws: string, change: Partial<Proposal> = {}, caseId = "case1") =>
  withWorkspace(ws, (tx) =>
    checkProposal(tx, caseId, { ...refundHat, ...change }),
  );
/** What the agent's propose and the executor do together. */
const apply = async (
  ws: string,
  change: Partial<Proposal> = {},
  caseId = "case1",
) => {
  const p = { ...refundHat, ...change };
  const saved = await withWorkspace(ws, async (tx) => {
    const checked = await checkProposal(tx, caseId, p);
    return checked.ok ? saveProposal(tx, caseId, p, "agent") : checked;
  });
  if ("ok" in saved) return saved;
  const done = await execute(ws, saved.id);
  return done === "done" ? { ok: true } : { ok: false, problem: done };
};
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
  // The model meant money to move, or items to count: dropping that part and
  // answering "done" would let the reply promise what never happens.
  [
    "money on a return label",
    {},
    { action: "return_label", amountCents: 2400 },
    /^Extra/,
  ],
  [
    "money on a replacement",
    {},
    { action: "replacement", amountCents: 2400 },
    /^Extra/,
  ],
  [
    "money on a reply",
    {},
    { action: "reply_only", orderNumber: null, lines: [], amountCents: 2400 },
    /^Extra/,
  ],
  ["items on store credit", {}, { action: "store_credit" }, /^Extra/],
  [
    "items on a cancellation",
    { status: "processing" },
    { action: "cancel_order", amountCents: 10200 },
    /^Extra/,
  ],
  [
    "items on a reply",
    {},
    { action: "reply_only", orderNumber: null, amountCents: null },
    /^Extra/,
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

/** A person reads the item's name wherever the crew reads a line's number. */
const named = (r: Awaited<ReturnType<typeof check>>) =>
  !r.ok && r.problem.startsWith("Line ")
    ? { said: expect.stringMatching(/^(hat|stove|An item) (?!.*o\d-)/) }
    : {};

describe.concurrent("what a shop's own system would refuse", () => {
  test.for(refusals)("%s, and checkProposal writes nothing", async ([
    ,
    setup,
    change,
    problem,
  ]) => {
    const ws = await shop(setup);
    const before = await look(ws);
    const result = await check(ws, change);
    expect(result).toEqual({
      ok: false,
      problem: expect.stringMatching(problem),
      ...named(result),
    });
    const after = await look(ws);
    expect(after).toEqual(before);
    expect(after.actions).toEqual([]);
  });

  // `lines` stays when a customer's words are deleted from a case. So no words
  // may ever get in. Whoever saves a draft asks this first.
  test("words of the customer cannot stand where an item's id does, whatever the action", async () => {
    const ws = await shop();
    const words = { lineId: "Mara says it came torn", quantity: 1 };
    for (const [action, amountCents] of [
      ["refund", 2400],
      ["replacement", null],
      ["return_label", null],
      ["store_credit", 500],
      ["cancel_order", 2400],
      ["reply_only", null],
    ] as const)
      for (const lines of [[words], [...refundHat.lines, words]]) {
        const draft = { ...refundHat, action, amountCents, lines };
        const result = await check(ws, draft);
        expect(result).toEqual({
          ok: false,
          problem: expect.stringMatching(/^Extra lines|is not in order/),
          ...named(result),
        });
        const said = await withWorkspace(ws, (tx) =>
          runTool(tx, "case1", "propose", draft, new Date()),
        );
        // The crew reads what it always read, and not what a person does.
        expect(said).toEqual({
          content: !result.ok && result.problem,
          isError: true,
          done: false,
        });
      }
    expect(
      await withWorkspace(ws, (tx) => tx.select().from(proposals)),
    ).toEqual([]);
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
      said: "hat has 0 left to settle, not 1. The rest was refunded or replaced before.",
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
          createdAt: expect.any(Date),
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
    expect(results.filter((r) => r.ok)).toHaveLength(1);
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
