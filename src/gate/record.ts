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
import { moneyInText, plural } from "@/lib/format";
import { daysBetween, type OpenQuestion } from "@/memory/questions";
import { countedOnce, type Proposal } from "@/shop/actions";
import type { Book } from "@/shop/policy";
import { priceToday } from "@/shop/queries";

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
      refunded: shopOrders.refundedCents,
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
      today: priceToday,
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
    .where(and(eq(shopActions.orderId, order.id), countedOnce));
  const units = (lineId: string, ...kinds: (typeof before)[number]["kind"][]) =>
    before
      .filter((a) => kinds.includes(a.kind))
      .flatMap((a) => a.lines)
      .reduce((n, l) => n + (l.lineId === lineId ? l.quantity : 0), 0);
  const { ordered, written, due, delivered } = order;
  return {
    here: order.status === "delivered",
    cancelled: order.status === "cancelled",
    ordered: daysBetween(ordered, written),
    due: due && daysBetween(due, written),
    delivered: delivered && daysBetween(delivered, written),
    lines: lines.map((l) => ({
      ...l,
      labelled: units(l.id, "return_label"),
      /** Neither refunded, sent again nor on its way back. */
      open: l.quantity - units(l.id, "refund", "replacement", "return_label"),
      /** The customer has it, or its replacement, and keeps it. */
      kept: l.quantity - units(l.id, "refund", "return_label"),
    })),
    /** Whether anything at all was given on it before. */
    touched: before.length > 0 || order.refunded > 0,
    refunded: order.refunded,
    /** What the items cost that those refunds were for. */
    refundedFor: lines.reduce(
      (sum, l) => sum + l.paid * units(l.id, "refund"),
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
 * What was given on the order before that this action does not go with, or null.
 * An item is settled once, and an order never gives back more than was paid. A
 * person may go past that. After it, code lets nothing more out alone.
 */
function givenBefore(
  record: Awaited<ReturnType<typeof recordOf>>,
  action: Action,
  wanted: { labelled: number; open: number; quantity: number }[],
  money: (cents: number) => string,
): string | null {
  // A replacement has the price of what it stands for, so the credit holds.
  if (record.credited && action !== "store_credit" && action !== "replacement")
    return `This order already had ${money(record.credited)} in store credit`;
  if (record.refunded > record.refundedFor)
    return `${money(record.refunded)} was already refunded on this order, for items that cost ${money(record.refundedFor)}`;
  if (action === "cancel_order" && record.touched)
    return "Something was already given on this order";
  if (wanted.some((l) => l.labelled && l.quantity > l.open))
    return "A return label was already sent for this item";
  return null;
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
  { days, currency }: Book,
): Promise<string | null> {
  const { action, orderNumber } = p;
  if (action === "reply_only") return null;
  if (orderNumber === null) throw new Error("offRecord: a draft of no order");
  const record = await recordOf(tx, caseId, orderNumber);
  const money = (cents: number) => moneyInText(cents, currency);
  // A draft can name an item on two lines. It wants both.
  const wanted = record.lines.flatMap((line) => {
    const quantity = p.lines.reduce(
      (n, l) => n + (l.lineId === line.id ? l.quantity : 0),
      0,
    );
    return quantity ? [{ ...line, quantity }] : [];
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
    const { credited } = record;
    let fell = 0;
    for (const l of record.lines) {
      if (l.today === null)
        return "I can't compare today's price of an item in this order with the price paid, so a person decides.";
      fell += Math.max(0, l.paid - l.today) * l.kept;
    }
    const on = record.lines.some((l) => l.kept < l.quantity)
      ? "the items still kept"
      : "this order";
    const given = credited
      ? ` ${money(credited)} in store credit was already given,`
      : "";
    return credited + (p.amountCents ?? 0) > fell
      ? `The price difference on ${on} comes to ${money(fell)},${given} and the draft gives ${money(p.amountCents ?? 0)}.`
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
  const before = givenBefore(record, action, wanted, money);
  if (before) return `${before}, so a person decides what is still due.`;
  if (action !== "refund") return null;
  const paid = wanted.reduce((sum, l) => sum + l.quantity * l.paid, 0);
  return p.amountCents === paid
    ? null
    : `The items cost ${money(paid)}, and the draft refunds ${money(p.amountCents ?? 0)}.`;
}
