import type { Proposal } from "@/shop/actions";
import { type Ask, ShopifyDown } from "./calls";
import { amountOf, centsOf, idOf, isParcel } from "./order";
import {
  ACTED,
  Acted,
  CANCEL,
  CANCELLATION,
  Cancel,
  Cancellation,
  type Cancelled,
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
/** Whether both are the same items, as many of each. */
export function sameItems(a: Lines, b: Lines): boolean {
  const [one, other] = [byLine(a), byLine(b)];
  return (
    one.size === other.size && [...one].every(([id, n]) => other.get(id) === n)
  );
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
/** The words of its errors for a person, or "" when there are none. */
const wordsOf = (errors: { message: string }[]) =>
  [
    ...errors
      .map(({ message }) => message)
      .join(" ")
      .trim(),
  ]
    .slice(0, MOST_WORDS)
    .join("");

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
  const refused = wordsOf(made.userErrors);
  if (refused) return { refused };
  throw new ShopifyDown("Shopify made no refund and did not say why");
}

/** What an order was paid with, and what of it went back, in cents. */
function moneyOf({ transactions, refunds, totalRefundedSet }: Cancelled) {
  const sum = (all: Cancelled["transactions"], ...kinds: string[]) =>
    all
      .filter((t) => kinds.includes(t.kind) && t.status === "SUCCESS")
      .reduce((cents, t) => cents + centsOf(t.amountSet.shopMoney.amount), 0);
  return {
    // With as many as one answer holds, some may be missing.
    paid:
      transactions.length < most.payments
        ? sum(transactions, "SALE", "CAPTURE")
        : Number.NaN,
    // Whether the total counts what is still on its way is not stated, so what
    // arrived is added up as well.
    back: sum(
      refunds.flatMap((r) => r.transactions.nodes),
      "REFUND",
    ),
    total: centsOf(totalRefundedSet.shopMoney.amount),
  };
}

/**
 * Why this order can no longer be cancelled as a person approved it, in a
 * sentence that stays true, or null. A request names no amount: Shopify gives
 * back all that is left, so that has to be what they saw.
 */
export async function notCancellable(
  ask: Ask,
  orderId: string,
  amountCents: number,
): Promise<string | null> {
  const id = gid("Order", orderId);
  const { order } = await ask(CANCELLATION, { id }, Cancellation);
  if (!order) return "Shopify no longer showed this order.";
  if (order.cancelledAt)
    return "The order was cancelled in Shopify before this went out.";
  if (order.fulfillments.some(isParcel))
    return "A parcel of this order had gone out before this did.";
  const { paid, total } = moneyOf(order);
  return paid - total === amountCents
    ? null
    : // Also true with so many payments that nobody knows what is left.
      "Shopify did not show that exactly the approved amount was left to refund.";
}

/**
 * The errors after which a cancellation surely did not begin. Shopify has one
 * for its own trouble too, and may add others.
 */
const SURE_NO = ["INVALID", "NOT_FOUND", "NO_REFUND_PERMISSION"];

/**
 * Asks Shopify to cancel an order and to give back what was paid. "sent" is only
 * that it took the request: whether anything happened, `look` alone says. A
 * second one is refused once the order is cancelled. Throws as `refund` does.
 */
export async function cancel(
  ask: Ask,
  orderId: string,
  executionId: string,
): Promise<"sent" | { refused: string }> {
  const { orderCancel: made } = await ask(
    CANCEL,
    { id: gid("Order", orderId), note: noteOf(executionId) },
    Cancel,
  );
  if (made.job) return "sent";
  const errors = made.orderCancelUserErrors;
  const refused = wordsOf(errors);
  if (refused && errors.every(({ code }) => SURE_NO.includes(code ?? "")))
    return { refused };
  throw new ShopifyDown("Shopify may have begun to cancel, and did not say so");
}

/** What became of the money of a payment that is on its way. */
const ON_ITS_WAY = ["PENDING", "AWAITING_RESPONSE", "UNKNOWN"];

type Look =
  | "done"
  | "under_way"
  | "unfinished"
  | "nothing"
  | "other"
  | "not_ours";

/** Whether an order was cancelled by this execution, and all of its money is back. */
function cancelledBy(
  order: Cancelled,
  executionId: string,
  amountCents: number,
): Look {
  if (!order.cancelledAt) return "nothing";
  // By whom is not shown yet, so nobody can say that it was not us.
  if (!order.cancellation) return "unfinished";
  const by = executionIn(order.cancellation.staffNote);
  // Two cases can be about one order, and the other one was ours too.
  if (by !== executionId) return by ? "other" : "not_ours";
  const { paid, back, total } = moneyOf(order);
  // Where less was paid than a person approved, that much cannot have gone back.
  if (paid >= amountCents && back === paid && total === paid) return "done";
  return order.refunds.some((r) =>
    r.transactions.nodes.some((t) => ON_ITS_WAY.includes(t.status)),
  )
    ? "under_way"
    : "unfinished";
}

/** A refund that gave its money back, as a copy would write it down. */
export type Refunded = { id: string; createdAt: Date };

/**
 * What Shopify has of this execution on its order: "done" for a cancellation, and
 * the refund itself for one that is done. "under_way" is with money that is on its
 * way back, and "unfinished" where none is shown that is: Shopify may have yet to
 * add it, or it never comes. "nothing" is no promise: a request can still be on its
 * way, and a cancellation can still begin. "other" is what fits
 * neither: another amount, other items, a payment that failed, an order that is not
 * shown in full, or one that another case cancelled. "not_ours" when nobody here
 * cancelled it.
 */
export async function look(
  ask: Ask,
  orderId: string,
  executionId: string,
  {
    action,
    lines,
    amountCents,
  }: { action: Proposal["action"]; lines: Lines; amountCents: number },
): Promise<Refunded | Look> {
  if (action === "cancel_order") {
    const id = gid("Order", orderId);
    const { order } = await ask(CANCELLATION, { id }, Cancellation);
    return order ? cancelledBy(order, executionId, amountCents) : "other";
  }
  const { order } = await ask(ACTED, { id: gid("Order", orderId) }, Acted);
  if (!order) return "other";
  const found = order.refunds
    .filter(({ note }) => executionIn(note) === executionId)
    .map((r) => {
      const payments = r.transactions.nodes;
      const given = r.refundLineItems.nodes.map((l) => ({
        lineId: idOf(l.lineItem.id),
        quantity: l.quantity,
      }));
      if (!sameItems(given, lines)) return "other";
      // Without a payment no money went back, or Shopify has yet to add it.
      if (!payments.length) return "unfinished";
      const cents = payments.reduce(
        (sum, t) => sum + centsOf(t.amountSet.shopMoney.amount),
        0,
      );
      if (cents !== amountCents || payments.some((t) => t.kind !== "REFUND"))
        return "other";
      if (payments.every((t) => t.status === "SUCCESS"))
        return centsOf(r.totalRefundedSet.shopMoney.amount) === amountCents
          ? { id: idOf(r.id), createdAt: new Date(r.processedAt) }
          : "other";
      return payments.every((t) =>
        ["SUCCESS", ...ON_ITS_WAY].includes(t.status),
      )
        ? "under_way"
        : "other";
    });
  // Staff can copy a note, so there can be several. One that fits is enough.
  const [done] = found
    .filter((f) => typeof f === "object")
    .sort((a, b) => +a.createdAt - +b.createdAt);
  if (done) return done;
  for (const state of ["under_way", "unfinished", "other"] as const)
    if (found.includes(state)) return state;
  // With as many as one answer holds, ours may be missing.
  return order.refunds.length < most.refunds ? "nothing" : "other";
}
