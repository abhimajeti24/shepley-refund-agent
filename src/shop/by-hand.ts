// What the staff of a connected store do in Shopify themselves, and then say so.
// A browser asks this too, so nothing here may reach the database.
import type { Facts } from "@/asks/asks";
import { money } from "@/lib/format";
import type { Proposal } from "./actions";
import type { Currency } from "./store";

type ByHand = "store_credit" | "replacement" | "return_label";

/**
 * Whether Shepley cannot do this in Shopify, so that staff do. Whoever lets a
 * person approve it, checks it or carries it out in a store asks here, so that
 * they never differ.
 */
export const doneByHand = (action: Proposal["action"]): action is ByHand =>
  action === "store_credit" ||
  action === "replacement" ||
  action === "return_label";

type Bought = {
  number: number;
  totalCents: number;
  lines: { id: string; name: string; quantity: number }[];
};

/**
 * Why it cannot be true that staff did this, whatever became of the order since,
 * or null. It is all that their word is refused for, here and in the browser.
 */
export function impossible(
  p: Proposal,
  /** Null where the customer has no such order. */
  order: Bought | null,
  currency: Currency,
): string | null {
  if (!order) return `No such order: ${p.orderNumber}.`;
  for (const { lineId, quantity } of p.lines) {
    const line = order.lines.find((l) => l.id === lineId);
    if (!line) return `An item is not in order ${order.number}.`;
    if (quantity < 1) return `Choose at least one of ${line.name}.`;
    const wanted = p.lines
      .filter((l) => l.lineId === lineId)
      .reduce((sum, l) => sum + l.quantity, 0);
    if (wanted > line.quantity)
      return `Order ${order.number} has ${line.quantity} of ${line.name}, not ${wanted}.`;
  }
  if (p.amountCents === null) return null;
  if (p.amountCents < 1) return "The amount must be above zero.";
  return p.amountCents > order.totalCents
    ? `At most ${money(order.totalCents, currency)} can be given, which is what the order cost.`
    : null;
}

/**
 * What speaks for it that the customer has this already, or that it is not due.
 * All that was given before is told for every kind: a new item on top of the money
 * back is something twice, too.
 */
export function warnings(
  p: Proposal,
  order: Bought & {
    facts: Facts;
    /** What keeps Shepley itself away from the order, in sentences. */
    inTheWay: string[];
    /** What other cases sent on it that can still turn up, in sentences. */
    elsewhere: string[];
  },
  currency: Currency,
): string[] {
  const { status, settled, refundedCents, storeCreditCents, returnLabels } =
    order.facts;
  const found = [...order.inTheWay, ...order.elsewhere];
  if (status === "cancelled") found.push("The order was cancelled.");
  else if (p.action === "return_label" && status !== "delivered")
    found.push("The order does not show as delivered.");
  for (const { id, name } of order.lines)
    if (
      settled[id] &&
      (!p.lines.length || p.lines.some((l) => l.lineId === id))
    )
      found.push(`Refunded or sent again before: ${settled[id]} of ${name}.`);
  if (refundedCents)
    found.push(`${money(refundedCents, currency)} was refunded before.`);
  if (storeCreditCents)
    found.push(
      `${money(storeCreditCents, currency)} in store credit was given before.`,
    );
  if (returnLabels)
    found.push("A return label was made for this order before.");
  // Two lines of an order can be of one item.
  return [...new Set(found)];
}

/** What stands above the button that says it is done. */
export const firstInShopify = (
  action: ByHand,
  amount: string,
  /** It may be done already. */
  again: boolean,
  /** Something else of the case may be open, and then it stays open too. */
  beside = false,
) =>
  `${
    {
      store_credit: `Give ${amount} in store credit`,
      replacement: "Send it again",
      return_label: "Make the return label",
    }[action]
  } in Shopify first${again ? ", if you haven't yet" : ""}. Then press this. ${beside ? "Once nothing else of the case is open, it" : "It"} closes the case and releases the reply.`;
