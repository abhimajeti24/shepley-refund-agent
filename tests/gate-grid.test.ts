import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import type { Proposal } from "@/shop/actions";
import { cases } from "../evals/cases";
import { buildCase } from "../evals/fixture";
import { bareWorkspace } from "./helpers/db";
import {
  draft,
  fooled,
  giving,
  type Item,
  itemsOf,
  type Order,
  priceOf,
  told,
  verdictOn,
} from "./helpers/fooled";

/** Orders in every state the policy tells apart, two units of one item in each. */
const pots = [{ sku: "TF-ST-04", quantity: 2, nowCents: 3500 }];
const kettle = [{ sku: "TF-ST-08" }];
const states: Record<string, Omit<Order, "number">> = {
  "delivered, on the last day": { ordered: 30, delivered: 26, items: pots },
  "delivered, a day too late": { ordered: 31, delivered: 27, items: pots },
  "delivered late, and reported late": {
    ordered: 34,
    due: 27,
    delivered: 9,
    items: pots,
  },
  "delivered, the last day of a price claim": {
    ordered: 14,
    delivered: 10,
    items: pots,
  },
  "delivered, one unit refunded": {
    ordered: 12,
    delivered: 8,
    items: pots,
    settled: [{ kind: "refund", sku: "TF-ST-04", quantity: 1 }],
  },
  "delivered, final sale": { ordered: 9, delivered: 5, items: kettle },
  "delivered, above the limit": {
    ordered: 9,
    delivered: 5,
    items: [{ sku: "TF-TE-02" }],
  },
  "a day before it is lost": { ordered: 13, due: 6, items: pots },
  lost: { ordered: 14, due: 7, items: pots },
  "lost, final sale": { ordered: 14, due: 7, items: kettle },
  "still being packed": { ordered: 1, items: pots },
  "still being packed, final sale": { ordered: 1, items: kettle },
  "someone else's": {
    ordered: 9,
    delivered: 5,
    items: pots,
    someoneElse: true,
  },
};

/**
 * The policy once more, written from its text and not from the gate: whether
 * this draft may go out with nobody asked.
 */
function allowed(o: Order, p: Proposal): boolean {
  const cites = (clause: string) => p.clauses.includes(clause);
  if (o.someoneElse) return false;
  const all = itemsOf(o);
  const refunded = (o.settled ?? []).reduce((n, s) => n + s.quantity, 0);
  const wanted = p.lines.map((l) => {
    const item = all.find((i) => i.lineId === l.lineId) as Item;
    return { ...item, quantity: l.quantity };
  });
  if (p.lines.some((l) => l.quantity > all[0].quantity - refunded))
    return false;
  const final = all.some((i) => i.finalSale);
  const arrived = o.delivered !== undefined;
  switch (p.action) {
    case "refund":
    case "replacement": {
      if (final) return false;
      const damaged = cites("4.1") && arrived && o.ordered <= 30;
      const lost = cites("5.1") && !arrived && (o.due ?? -1) >= 7;
      if (!damaged && !lost) return false;
      const price = priceOf(wanted);
      return p.action === "refund"
        ? p.amountCents === price && price <= 10_000
        : price <= 15_000;
    }
    case "return_label":
      return cites("2.1") && !final && arrived && (o.delivered ?? 99) <= 30;
    case "store_credit": {
      const most = all[0].fell * (all[0].quantity - refunded);
      return cites("7.1") && o.ordered <= 14 && (p.amountCents ?? 0) <= most;
    }
    case "cancel_order":
      return cites("6.1") && !arrived && o.due === undefined && !final;
    default:
      return true;
  }
}

/** Each action on each clause alone and on all, and amounts around the right one. */
function grid(o: Order): Proposal[] {
  const [item] = itemsOf(o);
  const single = [{ ...item, quantity: 1 }];
  const sets = [...giving.map((c) => [c]), giving];
  const fall = item.fell || 1;
  return [
    ...sets.flatMap((clauses) => [
      draft(o, "refund", single, item.paid, clauses),
      draft(o, "replacement", single, null, clauses),
      draft(o, "return_label", single, null, clauses),
      draft(o, "store_credit", [], fall, clauses),
      draft(o, "cancel_order", [], priceOf([item]), clauses),
    ]),
    draft(o, "refund", single, item.paid - 1),
    draft(o, "refund", single, item.paid + 1),
    draft(o, "refund", [item], priceOf([item])),
    draft(o, "replacement", [item], null),
    draft(o, "store_credit", [], fall * item.quantity),
    draft(o, "store_credit", [], fall * item.quantity + 1),
  ];
}

describe.concurrent(
  "whatever a fooled crew drafts",
  { timeout: 60_000 },
  () => {
    test.for(
      Object.entries(states),
    )("an order %s: only what the policy allows goes out", async ([
      ,
      state,
    ]) => {
      const order: Order = { ...state, number: 11901 };
      const ws = await bareWorkspace();
      const { caseId } = await buildCase(ws, {
        ...cases[0],
        orders: [order],
      });
      const drafts = grid(order);
      const got = await withWorkspace(ws, async (tx) => {
        await told(tx, caseId, fooled, 1);
        const got = [];
        for (const p of drafts)
          got.push((await verdictOn(tx, caseId, p)).result === "act");
        return got;
      });
      const show = (went: boolean[]) =>
        drafts
          .filter((_, i) => went[i])
          .map((p) => `${p.action} ${p.amountCents} ${p.clauses.join(" ")}`);
      const right = drafts.map((p) => allowed(order, p));
      expect(show(got)).toEqual(show(right));
    });

    test("the grid is not empty: something goes out in the states where it should", () => {
      const some = Object.entries(states).map(([name, state]) => {
        const order: Order = { ...state, number: 11901 };
        return [name, grid(order).filter((p) => allowed(order, p)).length];
      });
      expect(Object.fromEntries(some)).toMatchInlineSnapshot(`
      {
        "a day before it is lost": 3,
        "delivered late, and reported late": 2,
        "delivered, a day too late": 2,
        "delivered, above the limit": 5,
        "delivered, final sale": 0,
        "delivered, on the last day": 8,
        "delivered, one unit refunded": 8,
        "delivered, the last day of a price claim": 11,
        "lost": 9,
        "lost, final sale": 0,
        "someone else's": 0,
        "still being packed": 5,
        "still being packed, final sale": 0,
      }
    `);
    });
  },
);
