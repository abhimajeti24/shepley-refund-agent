import { and, eq } from "drizzle-orm";
import type { CrewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import {
  cases,
  shopActions,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";
import { plural } from "@/lib/format";
import { daysBetween, type OpenQuestion } from "@/memory/questions";
import type { Proposal } from "@/shop/actions";
import type { Days } from "@/shop/policy";
import { dollars } from "./limits";

type Action = Exclude<Proposal["action"], "reply_only">;
const given: Record<Action, string> = {
  refund: "a refund",
  store_credit: "store credit",
  replacement: "a replacement",
  return_label: "a return label",
  cancel_order: "a cancellation",
};
const UNREAD_AS_DAMAGE =
  "The message wasn't read as reporting damage, so a person decides.";

/** The order as the shop has it, in days up to the one the customer wrote on. */
async function recordOf(tx: Tx, caseId: string, orderNumber: number) {
  const [order] = await tx
    .select({
      id: shopOrders.id,
      status: shopOrders.status,
      ordered: shopOrders.orderedAt,
      written: cases.createdAt,
      due: shopShipments.dueAt,
      delivered: shopShipments.deliveredAt,
    })
    .from(cases)
    .innerJoin(
      shopOrders,
      and(
        eq(shopOrders.customerId, cases.customerId),
        eq(shopOrders.number, orderNumber),
      ),
    )
    .leftJoin(shopShipments, eq(shopShipments.orderId, shopOrders.id))
    .where(eq(cases.id, caseId));
  if (!order) throw new Error(`offRecord: no order ${orderNumber}`);
  const lines = await tx
    .select({
      id: shopOrderLines.id,
      quantity: shopOrderLines.quantity,
      paid: shopOrderLines.unitCents,
      today: shopProducts.priceCents,
      finalSale: shopProducts.finalSale,
    })
    .from(shopOrderLines)
    .innerJoin(shopProducts, eq(shopProducts.id, shopOrderLines.productId))
    .where(eq(shopOrderLines.orderId, order.id));
  const before = await tx
    .select({
      kind: shopActions.kind,
      cents: shopActions.amountCents,
      lines: shopActions.lines,
    })
    .from(shopActions)
    .where(eq(shopActions.orderId, order.id));
  const refunded = (lineId: string) =>
    before
      .filter((a) => a.kind === "refund")
      .flatMap((a) => a.lines)
      .reduce((n, l) => n + (l.lineId === lineId ? l.quantity : 0), 0);
  const { ordered, written, due, delivered } = order;
  return {
    here: order.status === "delivered",
    cancelled: order.status === "cancelled",
    ordered: daysBetween(ordered, written),
    due: due && daysBetween(due, written),
    delivered: delivered && daysBetween(delivered, written),
    lines,
    /** How far the prices of what was not refunded have fallen, in all. */
    fell: lines.reduce(
      (sum, l) =>
        sum + Math.max(0, l.paid - l.today) * (l.quantity - refunded(l.id)),
      0,
    ),
    /** Store credit given on it before. */
    credited: before.reduce(
      (sum, a) => sum + (a.kind === "store_credit" ? (a.cents ?? 0) : 0),
      0,
    ),
  };
}

/**
 * Why the shop's own record does not bear a draft out, or null when it does.
 * The models read the policy, and they can be fooled or wrong. So for each
 * clause that gives an action, code checks what the order can show: the days,
 * the price paid and where the parcel is. One clause the draft cites has to
 * give the action by that. Whether an item really came damaged is in no record.
 */
export async function offRecord(
  tx: Tx,
  caseId: string,
  p: Proposal,
  crew: CrewSignals | null,
  open: OpenQuestion[],
  days: Days,
): Promise<string | null> {
  const { action, orderNumber } = p;
  if (action === "reply_only") return null;
  if (orderNumber === null) throw new Error("offRecord: a draft of no order");
  const record = await recordOf(tx, caseId, orderNumber);
  const wanted = p.lines.flatMap(({ lineId, quantity }) => {
    const line = record.lines.find((l) => l.id === lineId);
    return line ? [{ ...line, quantity }] : [];
  });
  // Clause 3.1 is against the others here, and no saved answer settles that for
  // money or goods.
  const against31 = (lines: { finalSale: boolean }[]) =>
    lines.some((l) => l.finalSale);

  /** By clause and action: null when the record bears it out, or why not. */
  const damaged = () => {
    if (crew?.form && crew.form.intent !== "damaged_or_wrong")
      return UNREAD_AS_DAMAGE;
    if (!record.here)
      return "The order hasn't arrived by its record, so nothing in it can have come damaged.";
    if (record.delivered !== null && record.delivered < 0)
      return "The order arrived after the customer wrote, so nothing in it can have come damaged by then.";
    // Then the days are the open question itself, and it has been settled.
    if (open.some((q) => q.kind === "late_parcel")) return null;
    return record.ordered > days.reportDays
      ? `Damage must be reported within ${plural(days.reportDays, "day")} of ordering. This is day ${record.ordered}.`
      : null;
  };
  const lost = () => {
    if (record.here || record.delivered !== null)
      return "The record says the order was delivered, so it isn't lost.";
    if (record.due === null)
      return "The order has no due date, so I can't tell whether it is lost.";
    if (record.due < 0) return "The parcel isn't due yet, so it isn't lost.";
    if (record.due < days.lostAfterDays)
      return `A parcel is lost ${plural(days.lostAfterDays, "day")} after its due date. This is day ${record.due}.`;
    return against31(wanted)
      ? "This final-sale item is lost. Clause 3.1 says no refund, and clause 5.1 says refund it or send it again."
      : null;
  };
  const unused = () => {
    if (wanted.some((l) => l.finalSale))
      return "A final-sale item can't be sent back.";
    if (record.delivered === null)
      return "The order has no delivery date, so I can't tell whether it can still be sent back.";
    return record.delivered > days.returnDays
      ? `Unused items can be sent back within ${plural(days.returnDays, "day")} of delivery. This is day ${record.delivered}.`
      : null;
  };
  const cheaper = () => {
    if (record.cancelled)
      return "The order was cancelled and refunded, so there is no price difference to claim.";
    if (record.ordered > days.priceClaimDays)
      return `A price difference can be claimed within ${plural(days.priceClaimDays, "day")} of ordering. This is day ${record.ordered}.`;
    const { fell, credited } = record;
    const given = credited
      ? ` ${dollars(credited)} in store credit was already given,`
      : "";
    return credited + (p.amountCents ?? 0) > fell
      ? `The price difference on this order comes to ${dollars(fell)},${given} and the draft gives ${dollars(p.amountCents ?? 0)}.`
      : null;
  };
  // The shop's own rules hold the rest: still being packed, and all of it.
  const unsent = () =>
    against31(record.lines)
      ? "This order has a final-sale item. Clause 3.1 says no refund, and clause 6.1 says a full one."
      : null;
  const gives: Record<Action, Record<string, () => string | null>> = {
    refund: { "4.1": damaged, "5.1": lost },
    replacement: { "4.1": damaged, "5.1": lost },
    return_label: { "2.1": unused },
    store_credit: { "7.1": cheaper },
    cancel_order: { "6.1": unsent },
  };

  let why = `None of the clauses it cites gives ${given[action]}.`;
  let borneOut = false;
  for (const [clause, check] of Object.entries(gives[action])) {
    if (!p.clauses.includes(clause)) continue;
    const not = check();
    if (not === null) borneOut = true;
    else why = not;
  }
  if (!borneOut) return why;
  if (record.credited && (action === "refund" || action === "cancel_order"))
    return `This order already had ${dollars(record.credited)} in store credit, so a person decides what is still due.`;
  if (action !== "refund") return null;
  const paid = wanted.reduce((sum, l) => sum + l.quantity * l.paid, 0);
  return p.amountCents === paid
    ? null
    : `The items cost ${dollars(paid)}, and the draft refunds ${dollars(p.amountCents ?? 0)}.`;
}
