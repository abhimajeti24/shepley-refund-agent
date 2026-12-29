// What is still possible on an order. The shop's rules refuse by it, and the
// form for finishing a ticket offers by it, so nothing here may reach the
// database: a browser runs it too.
import type { Proposal } from "./actions";

type Action = Proposal["action"];
type Order = {
  status: "processing" | "in_transit" | "delivered" | "cancelled";
  totalCents: number;
  refundedCents: number;
};
/** One that Shopify may not show any more. */
type Shown = Order & { facts: { hidden?: boolean }; lines: { left: number }[] };

export const takesLines = (a: Action) =>
  a === "refund" || a === "replacement" || a === "return_label";
export const takesAmount = (a: Action) =>
  a === "refund" || a === "store_credit" || a === "cancel_order";

/** How many of a line can still be refunded, replaced or sent back. */
export const leftOfLine = (
  order: Pick<Order, "status">,
  line: { id: string; quantity: number },
  settled: Map<string, number>,
) =>
  order.status === "cancelled"
    ? 0
    : // In a store staff can send the same item again twice, with their own hands.
      Math.max(0, line.quantity - (settled.get(line.id) ?? 0));

/** The most an action may move on an order, in cents. */
export const mostCents = (
  order: Pick<Order, "totalCents" | "refundedCents">,
  action: Action,
) =>
  action === "store_credit"
    ? order.totalCents
    : order.totalCents - order.refundedCents;

/** Why an order as it stands rules an action out, or null. */
export function ruledOut(order: Pick<Order, "status">, action: Action) {
  if (action === "cancel_order" && order.status !== "processing")
    return "Already shipped or cancelled, so it cannot be cancelled.";
  if (action === "return_label" && order.status !== "delivered")
    return "Not delivered, so there is nothing to send back.";
  return null;
}

/** Whether an action can be done on an order at all, with some item or amount. */
export const possible = (
  order: Shown,
  action: Action,
  /** What staff do in Shopify themselves, whatever became of the order since. */
  byStaff = false,
) =>
  (byStaff ||
    (!order.facts.hidden &&
      !ruledOut(order, action) &&
      (!takesLines(action) || order.lines.some((l) => l.left > 0)))) &&
  (!takesAmount(action) || mostCents(order, action) > 0);
