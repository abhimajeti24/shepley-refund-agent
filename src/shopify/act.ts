import type { Proposal } from "@/shop/actions";
import { type Ask, ShopifyDown } from "./calls";
import { amountOf, centsOf, idOf } from "./order";
import {
  ACTED,
  Acted,
  most,
  PAYMENT,
  Payment,
  REFUND,
  Refund,
} from "./queries";

// What changes something in a store, and how to find it there again. None of
// this may be called while a transaction of the database is open.

const gid = (kind: "Order" | "LineItem", id: string) =>
  `gid://shopify/${kind}/${id}`;

/** What stands on whatever an execution does in Shopify, for the shop's staff too. */
export const noteOf = (executionId: string) => `Shepley ${executionId}`;
/** The execution a note names. Only when that is all of it: staff write notes too. */
export const executionIn = (note: string | null): string | null =>
  note?.match(
    /^Shepley (exe_[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})$/,
  )?.[1] ?? null;

type Lines = Proposal["lines"];
/** How many of each item, as a draft can name one twice. In the order they are in. */
function byLine(lines: Lines) {
  const all = new Map<string, number>();
  for (const { lineId, quantity } of lines)
    all.set(lineId, (all.get(lineId) ?? 0) + quantity);
  return all;
}

/** What a refund goes back to. */
export type Paid = { id: string; gateway: string };
/** The one payment of this order, or null when that is not clear. */
export async function paymentOf(
  ask: Ask,
  orderId: string,
): Promise<Paid | null> {
  const { order } = await ask(PAYMENT, { id: gid("Order", orderId) }, Payment);
  const [paid, ...more] =
    order?.transactions.filter(
      (t) => ["SALE", "CAPTURE"].includes(t.kind) && t.status === "SUCCESS",
    ) ?? [];
  if (!paid?.gateway || more.length) return null;
  return { id: paid.id, gateway: paid.gateway };
}

/** At most so much of what Shopify says is shown to a person. */
const MOST_WORDS = 200;

/**
 * Asks Shopify for a refund to this payment. Whatever comes back, `look` says
 * what became of it: a refund that exists has not always given money back, and
 * the refusal of a repeated request can hide a first one that went through.
 * Throws when no answer came or it cannot be read. Then it may have happened.
 */
export async function refund(
  ask: Ask,
  {
    orderId,
    payment,
    lines,
    amountCents,
    executionId,
    key,
  }: {
    orderId: string;
    payment: Paid;
    lines: Lines;
    amountCents: number;
    executionId: string;
    /** The same one with other words is refused, so all of this stays the same. */
    key: string;
  },
): Promise<"sent" | { refused: string }> {
  const order = gid("Order", orderId);
  const { refundCreate: made } = await ask(
    REFUND,
    {
      input: {
        orderId: order,
        note: noteOf(executionId),
        notify: false,
        refundLineItems: [...byLine(lines)].map(([lineId, quantity]) => ({
          lineItemId: gid("LineItem", lineId),
          quantity,
          restockType: "NO_RESTOCK",
        })),
        // Without one, Shopify makes a refund that gives no money back.
        transactions: [
          {
            orderId: order,
            parentId: payment.id,
            kind: "REFUND",
            gateway: payment.gateway,
            amount: amountOf(amountCents),
          },
        ],
      },
      key,
    },
    Refund,
  );
  // Before the errors: with one beside it, the money can have moved all the same.
  if (made.refund) return "sent";
  const said = made.userErrors
    .map(({ message }) => message)
    .join(" ")
    .trim();
  if (said) return { refused: [...said].slice(0, MOST_WORDS).join("") };
  throw new ShopifyDown("Shopify made no refund and did not say why");
}

/** What became of the money of a payment that is on its way. */
const ON_ITS_WAY = ["PENDING", "AWAITING_RESPONSE", "UNKNOWN"];

/**
 * What Shopify has of this execution on its order. "nothing" is no promise: a
 * request can still be on its way. "other" is what fits neither: another amount,
 * other items, a payment that failed, or an order that is not shown in full.
 */
export async function look(
  ask: Ask,
  orderId: string,
  executionId: string,
  { lines, amountCents }: { lines: Lines; amountCents: number },
): Promise<"done" | "under_way" | "nothing" | "other"> {
  const { order } = await ask(ACTED, { id: gid("Order", orderId) }, Acted);
  if (!order) return "other";
  const wanted = byLine(lines);
  const found = order.refunds
    .filter(({ note }) => executionIn(note) === executionId)
    .map((r) => {
      const payments = r.transactions.nodes;
      const given = byLine(
        r.refundLineItems.nodes.map((l) => ({
          lineId: idOf(l.lineItem.id),
          quantity: l.quantity,
        })),
      );
      const sameItems =
        given.size === wanted.size &&
        [...wanted].every(([id, n]) => given.get(id) === n);
      if (!sameItems) return "other";
      // Without a payment no money went back, or Shopify has yet to add it.
      if (!payments.length) return "under_way";
      const cents = payments.reduce(
        (sum, t) => sum + centsOf(t.amountSet.shopMoney.amount),
        0,
      );
      if (cents !== amountCents || payments.some((t) => t.kind !== "REFUND"))
        return "other";
      if (payments.every((t) => t.status === "SUCCESS"))
        return centsOf(r.totalRefundedSet.shopMoney.amount) === amountCents
          ? "done"
          : "other";
      return payments.every((t) =>
        ["SUCCESS", ...ON_ITS_WAY].includes(t.status),
      )
        ? "under_way"
        : "other";
    });
  // Staff can copy a note, so there can be several. One that fits is enough.
  for (const state of ["done", "under_way", "other"] as const)
    if (found.includes(state)) return state;
  // With as many as one answer holds, ours may be missing.
  return order.refunds.length < most.refunds ? "nothing" : "other";
}
