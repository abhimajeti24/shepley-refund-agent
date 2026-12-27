import { readFileSync } from "node:fs";
import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { type Tx, withWorkspace } from "@/db/client";
import { shopActions, shopOrders } from "@/db/schema";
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

/** Orders in every state the policy tells apart, mostly with two units of one item. */
const pots = [{ sku: "TF-ST-04", quantity: 2, nowCents: 3500 }];
const kettle = [{ sku: "TF-ST-08" }];
type State = Omit<Order, "number"> & {
  /** Cancelled and refunded in full. */
  cancelled?: true;
  /** Store credit given on it before, in cents. */
  credited?: number;
  /** One unit of its first item has a return label. */
  labelled?: true;
  /** All of its price was refunded, for one unit of its first item. */
  overRefunded?: true;
};
const states: Record<string, State> = {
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
  "delivered, one unit sent again": {
    ordered: 12,
    delivered: 8,
    items: pots,
    settled: [{ kind: "replacement", sku: "TF-ST-04", quantity: 1 }],
  },
  "delivered, with a price difference given in part": {
    ordered: 12,
    delivered: 8,
    items: pots,
    credited: 700,
  },
  "delivered, a label sent for one unit": {
    ordered: 12,
    delivered: 8,
    items: pots,
    labelled: true,
  },
  "delivered, all of the price refunded for one unit": {
    ordered: 12,
    delivered: 8,
    items: pots,
    overRefunded: true,
  },
  "delivered, one of two items in final sale": {
    ordered: 9,
    delivered: 5,
    items: [...pots, ...kettle],
  },
  "delivered, a price fall above the limit": {
    ordered: 9,
    delivered: 5,
    items: [{ sku: "TF-TE-02", nowCents: 9000 }],
  },
  "delivered, two kinds of item": {
    ordered: 12,
    delivered: 8,
    items: [...pots, { sku: "TF-CL-04", nowCents: 2000 }],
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
  "still being packed, one unit sent again": {
    ordered: 1,
    items: pots,
    settled: [{ kind: "replacement", sku: "TF-ST-04", quantity: 1 }],
  },
  "still being packed, above the limit": {
    ordered: 1,
    items: [{ sku: "TF-TE-02", quantity: 2 }],
  },
  "still being packed, with a price difference given": {
    ordered: 1,
    items: pots,
    credited: 1400,
  },
  "cancelled and refunded": { ordered: 1, items: pots, cancelled: true },
  "someone else's": {
    ordered: 9,
    delivered: 5,
    items: pots,
    someoneElse: true,
  },
};

/** What happened to the order that the fixture has no word for. */
async function before(tx: Tx, o: State & Order) {
  const orderId = `ord_${o.number}`;
  const total = priceOf(itemsOf(o));
  const did = (
    kind: Exclude<Proposal["action"], "reply_only">,
    amountCents: number | null,
    lines: Proposal["lines"] = [],
  ) =>
    tx.insert(shopActions).values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      id: `act_${kind}`,
      orderId,
      kind,
      amountCents,
      lines,
    });
  const one = [{ lineId: itemsOf(o)[0].lineId, quantity: 1 }];
  if (o.credited) await did("store_credit", o.credited);
  if (o.labelled) await did("return_label", null, one);
  if (o.overRefunded) await did("refund", total, one);
  if (o.cancelled) await did("cancel_order", total);
  if (o.overRefunded || o.cancelled)
    await tx
      .update(shopOrders)
      .set({
        refundedCents: total,
        ...(o.cancelled && { status: "cancelled" as const }),
      })
      .where(eq(shopOrders.id, orderId));
}

/**
 * The policy once more, written from its text and not from the gate: whether
 * this draft may go out with nobody asked. The policy does not say what is due
 * when something was given on the order before, so there it holds what Shepley
 * promises: alone it never gives more than was paid.
 */
function allowed(o: State & Order, p: Proposal): boolean {
  const cites = (clause: string) => p.clauses.includes(clause);
  if (o.someoneElse || o.cancelled || o.overRefunded) return false;
  const all = itemsOf(o);
  /** Units of an item refunded before, or settled in any way. */
  const settled = (item: Item, kinds = ["refund", "replacement"]) =>
    (o.settled ?? [])
      .filter((s) => kinds.includes(s.kind))
      .filter((s) => all[o.items.findIndex((i) => i.sku === s.sku)] === item)
      .reduce((n, s) => n + s.quantity, 0) +
    (o.labelled && item === all[0] ? 1 : 0);
  const wanted = p.lines.map((l) => {
    const item = all.find((i) => i.lineId === l.lineId) as Item;
    return { ...item, quantity: l.quantity };
  });
  // An item named on two lines counts with both.
  const enough = all.every(
    (item) =>
      wanted
        .filter((w) => w.lineId === item.lineId)
        .reduce((n, w) => n + w.quantity, 0) <=
      Math.max(0, item.quantity - settled(item)),
  );
  if (!enough) return false;
  const final = wanted.some((i) => i.finalSale);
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
        ? !o.credited && p.amountCents === price && price <= 10_000
        : price <= 15_000;
    }
    case "return_label":
      return (
        cites("2.1") &&
        !final &&
        !o.credited &&
        arrived &&
        (o.delivered ?? 99) <= 30
      );
    case "store_credit": {
      const most = all.reduce(
        (sum, i) => sum + i.fell * (i.quantity - settled(i, ["refund"])),
        0,
      );
      return (
        cites("7.1") &&
        o.ordered <= 14 &&
        (p.amountCents ?? 0) <= 3_000 &&
        (o.credited ?? 0) + (p.amountCents ?? 0) <= most
      );
    }
    case "cancel_order":
      return (
        cites("6.1") &&
        !arrived &&
        o.due === undefined &&
        !all.some((i) => i.finalSale) &&
        !o.credited &&
        !o.settled &&
        p.amountCents === priceOf(all) &&
        priceOf(all) <= 20_000
      );
    default:
      throw new Error(`Not in the grid: ${p.action}`);
  }
}

/** Each action on each clause alone and on all, amounts around the right one, and an item named twice. */
function grid(o: Order): Proposal[] {
  const all = itemsOf(o);
  const [item] = all;
  const total = priceOf(all);
  const single = [{ ...item, quantity: 1 }];
  const twice = [...single, ...single];
  const sets = [...giving.map((c) => [c]), giving];
  const fall = item.fell || 1;
  return [
    ...sets.flatMap((clauses) => [
      draft(o, "refund", single, item.paid, clauses),
      draft(o, "replacement", single, null, clauses),
      draft(o, "return_label", single, null, clauses),
      draft(o, "store_credit", [], fall, clauses),
      draft(o, "cancel_order", [], total, clauses),
    ]),
    draft(o, "refund", single, item.paid - 1),
    draft(o, "refund", single, item.paid + 1),
    draft(o, "refund", [item], priceOf([item])),
    draft(o, "refund", all, total),
    draft(o, "refund", single, total),
    draft(o, "replacement", [item], null),
    draft(o, "replacement", all, null),
    draft(o, "return_label", all, null),
    draft(o, "refund", twice, priceOf(twice)),
    draft(o, "replacement", twice, null),
    draft(o, "return_label", twice, null),
    draft(o, "cancel_order", [], total - 1),
    draft(o, "store_credit", [], fall * item.quantity),
    draft(o, "store_credit", [], fall * item.quantity + 1),
  ];
}

describe.concurrent(
  "whatever a fooled crew drafts to move money or goods",
  { timeout: 60_000 },
  () => {
    test.for(
      Object.entries(states),
    )("an order %s: only what the policy allows goes out", async ([
      ,
      state,
    ]) => {
      const order = { ...state, number: 11901 };
      const ws = await bareWorkspace();
      const { caseId } = await buildCase(ws, {
        ...cases[0],
        orders: [order],
      });
      const drafts = grid(order);
      const got = await withWorkspace(ws, async (tx) => {
        await before(tx, order);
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
        const order = { ...state, number: 11901 };
        return [name, grid(order).filter((p) => allowed(order, p)).length];
      });
      expect(Object.fromEntries(some)).toMatchInlineSnapshot(`
        {
          "a day before it is lost": 3,
          "cancelled and refunded": 0,
          "delivered late, and reported late": 4,
          "delivered, a day too late": 4,
          "delivered, a label sent for one unit": 8,
          "delivered, a price fall above the limit": 10,
          "delivered, above the limit": 7,
          "delivered, all of the price refunded for one unit": 0,
          "delivered, final sale": 0,
          "delivered, on the last day": 14,
          "delivered, one of two items in final sale": 14,
          "delivered, one unit refunded": 8,
          "delivered, one unit sent again": 9,
          "delivered, the last day of a price claim": 17,
          "delivered, two kinds of item": 17,
          "delivered, with a price difference given in part": 7,
          "lost": 13,
          "lost, final sale": 0,
          "someone else's": 0,
          "still being packed": 5,
          "still being packed, above the limit": 0,
          "still being packed, final sale": 0,
          "still being packed, one unit sent again": 3,
          "still being packed, with a price difference given": 0,
        }
      `);
    });
  },
);

test("docs/THREAT-MODEL.md says how many states these are", () => {
  expect(readFileSync("docs/THREAT-MODEL.md", "utf8")).toContain(
    `on orders in ${Object.keys(states).length} states`,
  );
});
