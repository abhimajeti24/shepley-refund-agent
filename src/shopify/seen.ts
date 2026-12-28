import { and, eq } from "drizzle-orm";
import { crewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import { cases, proposals, shopOrders } from "@/db/schema";
import { draftOrder } from "@/memory/questions";
import { parseOrderNumber } from "@/shop/queries";
import { storeOf } from "@/shop/store";

/**
 * "order 1007", "order number 1007", "order no. 1007", "order: 1007", or only a
 * hash before the number.
 * Shopify counts from 1001, so "order 3 hats" names none, and nor does a day
 * like 2026-12-01.
 * Anyone may write what this reads. So no two neighbouring parts take the same
 * characters: every way to share 10,000 spaces between them took minutes.
 */
const NAMED =
  /(?:#|\borders?(?:\s+(?:number|no\.?))?)[\s:]*(\d{4,9})(?!\w|[-/.]\d{1,2}[-/.]\d)/gi;

/** The orders a text names. A bare number is none: it can be a price or a phone. */
export const namedOrders = (text: string): number[] => [
  ...new Set(
    [...text.matchAll(NAMED)].flatMap(([, digits]) => {
      const number = parseOrderNumber(digits);
      return number ? [number] : [];
    }),
  ),
];

const list = new Intl.ListFormat("en-GB");
/** "order 1007", or "orders 1007 and 1009". */
export const orders = (numbers: number[]) =>
  `order${numbers.length > 1 ? "s" : ""} ${list.format(numbers.map(String))}`;
/**
 * Shopify gives an app like this one the orders of 60 days. An order is as
 * likely missing because the customer placed it with another address.
 */
export const cannotSee = (numbers: number[]) =>
  `I can't see ${orders(numbers)} among this customer's orders of the last 60 days.`;

/** The numbers of the orders that the last copy shows for whoever wrote this case. */
const shown = async (tx: Tx, caseId: string) =>
  (
    await tx
      .select({ number: shopOrders.number })
      .from(cases)
      .innerJoin(
        shopOrders,
        and(
          eq(shopOrders.workspaceId, cases.workspaceId),
          eq(shopOrders.customerId, cases.customerId),
          eq(shopOrders.hidden, false),
        ),
      )
      .where(eq(cases.id, caseId))
  ).map((o) => o.number);

/**
 * The orders that a ticket names, or that the crew read in it, and that the
 * copy does not show for its sender. None in a sample shop.
 */
export async function unseen(tx: Tx, caseId: string): Promise<number[]> {
  if (!(await storeOf(tx))) return [];
  const [ticket] = await tx
    .select({ subject: cases.subject, message: cases.message })
    .from(cases)
    .where(eq(cases.id, caseId));
  const crew = await crewSignals(tx, caseId);
  // A model filled the form in, so any number can be there.
  const read = (crew?.form?.orderNumbers ?? []).filter((n) =>
    parseOrderNumber(String(n)),
  );
  const seen = await shown(tx, caseId);
  return [
    ...new Set([
      ...namedOrders(ticket.subject),
      ...namedOrders(ticket.message),
      ...read,
    ]),
  ]
    .filter((n) => !seen.includes(n))
    .sort((a, b) => a - b);
}

/**
 * The order that a reply rests on when the draft names none, or null when that
 * is not clear: the one the customer named, or the only one they have.
 */
export async function orderBehind(
  tx: Tx,
  caseId: string,
  proposalId: string,
): Promise<number | null> {
  const [p] = await tx
    .select({ action: proposals.action, orderNumber: proposals.orderNumber })
    .from(proposals)
    .where(eq(proposals.id, proposalId));
  if (!p || p.orderNumber !== null) return null;
  const seen = await shown(tx, caseId);
  const named = draftOrder(p, await crewSignals(tx, caseId));
  if (named !== null) return seen.includes(named) ? named : null;
  return seen.length === 1 ? seen[0] : null;
}
