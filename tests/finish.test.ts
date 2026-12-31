import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  type Filled,
  filledFrom as filledFromIn,
  notFilled,
  read as readIn,
  sameProposal,
} from "@/app/(app)/asks/finish";
import { openAsk } from "@/asks/asks";
import { askDetail, type OwnOrder } from "@/asks/queries";
import { type Tx, withWorkspace } from "@/db/client";
import { shopActions, shopOrders } from "@/db/schema";
import { checkProposal, type Proposal } from "@/shop/actions";
import { possible } from "@/shop/left";
import { type Setup, shop } from "./helpers/shop";

const actions = [
  "refund",
  "store_credit",
  "replacement",
  "return_label",
  "cancel_order",
  "reply_only",
] as const satisfies Proposal["action"][];

/** The sample shop sells in dollars. */
const read = (filled: Filled, orders: OwnOrder[]) =>
  readIn(filled, orders, "USD", false);
const filledFrom = (p: Proposal, orders: OwnOrder[]) =>
  filledFromIn(p, orders, "USD", false);

/** A shop with an ask nobody drafted anything for, and what the form is given. */
async function asked(setup: Setup, before?: (tx: Tx, ws: string) => unknown) {
  const ws = await shop(setup);
  return withWorkspace(ws, async (tx) => {
    await before?.(tx, ws);
    const { id } = await openAsk(tx, {
      caseId: "case1",
      proposalId: null,
      rule: "model_unavailable",
      question: "This one is yours.",
      found: [],
      wouldDo: "",
    });
    const orders = (await askDetail(tx, id, true))?.orders ?? [];
    expect(orders).toHaveLength(1);
    return { ws, orders };
  });
}
const settled =
  (lines: { lineId: string; quantity: number }[]) => (tx: Tx, ws: string) =>
    tx.insert(shopActions).values({
      workspaceId: ws,
      id: "earlier",
      caseId: null,
      orderId: "o1",
      kind: "replacement",
      amountCents: null,
      lines,
    });
const hat = { lineId: "o1-hat", quantity: 1 };
const stoves = (quantity: number) => ({ lineId: "o1-stove", quantity });

/** Everything a person could put into the form for one action on the order. */
const everything = (action: Proposal["action"], order: OwnOrder): Filled[] =>
  [0, 1, 2].flatMap((stove) =>
    [0, 1].flatMap((hats) =>
      [null, "0", "24", "102", "102.01"].map((amount) => ({
        action,
        order: order.number,
        facts: order.facts,
        told: null,
        quantities: { "o1-stove": stove, "o1-hat": hats },
        amount,
        reply: "Here you are.",
      })),
    ),
  );

describe.concurrent("the form offers what the server takes, and nothing else", () => {
  test.each<[string, Setup, Parameters<typeof asked>[1]?]>([
    ["being packed", { status: "processing" }],
    ["on its way", { status: "in_transit" }],
    ["delivered", { status: "delivered" }],
    ["cancelled", { status: "cancelled" }],
    ["partly refunded", { refundedCents: 6100 }],
    [
      "being packed, all refunded",
      { status: "processing", refundedCents: 10200 },
    ],
    ["with one of three items settled", {}, settled([stoves(1)])],
    ["with every item settled", {}, settled([stoves(2), hat])],
  ])(
    "an order %s",
    async (_, setup, before) => {
      const { ws, orders } = await asked(setup, before);
      await withWorkspace(ws, async (tx) => {
        // Much of what can be typed comes to the same proposal: ask once for each.
        const checked = new Map<string, boolean>();
        const takes = async (p: Proposal) => {
          const key = JSON.stringify(p);
          const ok =
            checked.get(key) ??
            (await checkProposal(tx, "case1", p, "waiting")).ok;
          checked.set(key, ok);
          return ok;
        };
        for (const action of actions) {
          let sent = 0;
          for (const filled of everything(action, orders[0])) {
            const { proposal, problems } = read(filled, orders);
            const ok = await takes(proposal);
            // What the form lets through goes through, and what it holds back would not.
            expect({ filled, ok }).toEqual({
              filled,
              ok: Object.keys(problems).length === 0,
            });
            if (ok) sent++;
          }
          if (action !== "reply_only")
            expect([action, sent > 0]).toEqual([
              action,
              possible(orders[0], action),
            ]);
        }
      });
      // Some fifty checks each, while other files run beside it.
    },
    60_000,
  );
});

describe("what the form makes of what is typed", () => {
  const order = {
    number: 10001,
    status: "delivered" as const,
    orderedOn: new Date(0),
    totalCents: 10200,
    refundedCents: 0,
    facts: {
      status: "delivered",
      refundedCents: 0,
      settled: {},
      deliveredOn: null,
      storeCreditCents: 0,
      returnLabels: 0,
    },
    inTheWay: [],
    elsewhere: [],
    lines: [
      { id: "stove", name: "Stove", quantity: 2, left: 2, paidCents: 3900 },
      { id: "hat", name: "Hat", quantity: 1, left: 1, paidCents: 2400 },
    ],
  };
  const filled: Filled = {
    ...notFilled,
    action: "refund",
    order: 10001,
    facts: order.facts,
    quantities: { stove: 1, hat: 1 },
    reply: "Here you are.",
  };

  test("starts at a reply, and asks for its words", () => {
    expect(read(notFilled, [order])).toEqual({
      order: null,
      changed: false,
      amount: "",
      proposal: {
        action: "reply_only",
        orderNumber: null,
        lines: [],
        amountCents: null,
        clauses: [],
        reply: "",
      },
      problems: { reply: "Write the reply first." },
    });
  });

  test("an amount starts at what was paid for the items, until one is typed", () => {
    expect(read(filled, [order])).toMatchObject({
      amount: "63.00",
      proposal: { amountCents: 6300 },
      problems: {},
    });
    expect(read({ ...filled, quantities: { stove: 2 } }, [order]).amount).toBe(
      "78.00",
    );
    expect(read({ ...filled, amount: "20" }, [order])).toMatchObject({
      amount: "20",
      proposal: { amountCents: 2000 },
    });
    // Store credit takes no items, so there is nothing to start from.
    expect(read({ ...filled, action: "store_credit" }, [order])).toMatchObject({
      amount: "",
      proposal: { lines: [], amountCents: null },
      problems: { amount: "Use an amount like 42.00." },
    });
  });

  test("never starts at more than is left", () => {
    const partly = { ...order, refundedCents: 6100 };
    expect(read(filled, [partly])).toMatchObject({
      amount: "41.00",
      problems: {},
    });
    expect(read({ ...filled, amount: "41.01" }, [partly]).problems).toEqual({
      amount: "At most $41.00 is left to refund.",
    });
    expect(
      read({ ...filled, action: "store_credit", amount: "102.01" }, [partly])
        .problems,
    ).toEqual({
      amount: "At most $102.00 can be given, which is what the order cost.",
    });
  });

  test("cancelling refunds what is left, whatever was typed before", () => {
    const packed = {
      ...order,
      status: "processing" as const,
      refundedCents: 200,
    };
    expect(
      read({ ...filled, action: "cancel_order", amount: "5" }, [packed]),
    ).toMatchObject({
      proposal: { amountCents: 10000, lines: [] },
      problems: {},
    });
  });

  test("an order that cannot take the action is not chosen", () => {
    expect(read({ ...filled, action: "cancel_order" }, [order])).toMatchObject({
      order: null,
      proposal: { orderNumber: null, amountCents: null },
      problems: {
        order: "Order 10001 can't take this now. Choose another one.",
      },
    });
    expect(read({ ...filled, order: 10002 }, [order]).problems).toEqual({
      order: "Choose an order.",
    });
  });

  test("a reply names no order, also when one was chosen before", () => {
    expect(read({ ...filled, action: "reply_only" }, [order])).toMatchObject({
      order: null,
      proposal: { orderNumber: null, lines: [], amountCents: null },
      problems: {},
    });
  });

  test("no item is one problem, not two", () => {
    expect(read({ ...filled, quantities: {} }, [order]).problems).toEqual({
      items: "Choose at least one item.",
    });
  });

  describe("filled with what was chosen before", () => {
    const before: Proposal = {
      action: "refund",
      orderNumber: 10001,
      lines: [
        { lineId: "hat", quantity: 1 },
        { lineId: "stove", quantity: 1 },
      ],
      amountCents: 6300,
      clauses: [],
      reply: "Here you are.",
    };

    test("an amount that is the sum of the items goes on following them", () => {
      const filled = filledFrom(before, [order]);
      expect(filled).toMatchObject({ amount: null, facts: order.facts });
      expect(read(filled, [order]).changed).toBe(false);
      expect(
        read({ ...filled, quantities: { hat: 1 } }, [order]).proposal,
      ).toMatchObject({ amountCents: 2400 });
    });

    test("any other amount stays as it was", () => {
      const filled = filledFrom({ ...before, amountCents: 5000 }, [order]);
      expect(filled.amount).toBe("50.00");
      expect(read(filled, [order]).proposal.amountCents).toBe(5000);
    });

    test.each<[string, Proposal]>([
      ["a refund", before],
      [
        "a reply",
        {
          ...before,
          action: "reply_only",
          orderNumber: null,
          lines: [],
          amountCents: null,
        },
      ],
      ["store credit", { ...before, action: "store_credit", lines: [] }],
    ])("untouched it is the same as before: %s", (_, p) => {
      const { proposal } = read(filledFrom(p, [order]), [order]);
      expect(sameProposal(proposal, p)).toBe(true);
    });

    test.each<[string, Partial<Proposal>]>([
      ["action", { action: "store_credit", lines: [] }],
      ["order", { orderNumber: 10003 }],
      ["items", { lines: [{ lineId: "stove", quantity: 1 }] }],
      [
        "quantity",
        {
          lines: [
            { lineId: "stove", quantity: 2 },
            { lineId: "hat", quantity: 1 },
          ],
        },
      ],
      ["amount", { amountCents: 6200 }],
      ["reply", { reply: "Here." }],
    ])("another %s is a change, and another order of the items is none", (_, part) => {
      expect(
        sameProposal(before, {
          ...before,
          lines: [...before.lines].reverse(),
        }),
      ).toBe(true);
      expect(sameProposal(before, { ...before, ...part })).toBe(false);
    });

    test("what the order can no longer take is said at the first press", () => {
      const now = {
        ...order,
        lines: [order.lines[0], { ...order.lines[1], left: 0 }],
      };
      const filled = filledFrom(before, [now]);
      expect(read(filled, [now]).changed).toBe(true);
      // Told, it has the facts of now, and the next press sends them.
      const told: Filled = { ...filled, facts: now.facts, told: [] };
      expect(read(told, [now]).changed).toBe(false);
    });
  });
});

test("what was refunded since the form was opened is refused by the server", async () => {
  const { ws, orders } = await asked({});
  const { proposal } = read(
    {
      ...notFilled,
      action: "refund",
      order: 10001,
      facts: orders[0].facts,
      quantities: { "o1-hat": 1 },
      reply: "Here you are.",
    },
    orders,
  );
  const check = await withWorkspace(ws, async (tx) => {
    await tx
      .update(shopOrders)
      .set({ refundedCents: 10200 })
      .where(eq(shopOrders.id, "o1"));
    return checkProposal(tx, "case1", proposal, "waiting");
  });
  expect(check).toMatchObject({ ok: false });
});
