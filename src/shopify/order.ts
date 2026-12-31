import type { Currency } from "@/shop/store";
import { most, type ShopifyOrder } from "./queries";

// An order as Shopify tells it, made into the rows that the sample shop has.
// Nothing is guessed: whatever those rows cannot say truly has a name here, and
// then Shepley does nothing about the order but answer.

export const misfits = [
  "unpaid",
  "not_online",
  "several_payments",
  "gift_card",
  "several_parcels",
  "part_unsent",
  "other_currency",
  "odd_price",
  "edited",
  "duties",
  "returning",
  "too_long",
  "over_refunded",
  "refund_open",
  "cancelled_unrefunded",
] as const;
export type Misfit = (typeof misfits)[number];

/** Why Shepley cannot work on this order, in a sentence. */
export const misfitWords: Record<Misfit, (order: number) => string> = {
  unpaid: (n) => `Order ${n} isn't paid in full.`,
  not_online: (n) => `Order ${n} wasn't paid online.`,
  several_payments: (n) => `Order ${n} was paid in more than one payment.`,
  gift_card: (n) => `Order ${n} has a gift card or store credit in it.`,
  several_parcels: (n) => `Order ${n} went out in more than one parcel.`,
  part_unsent: (n) => `A part of order ${n} isn't sent yet.`,
  other_currency: (n) =>
    `Order ${n} was paid in another currency than the shop's.`,
  odd_price: (n) =>
    `An item in order ${n} costs nothing, or its price has a fraction of a cent.`,
  edited: (n) => `Order ${n} was edited after it was placed.`,
  duties: (n) => `Order ${n} has duties or import fees.`,
  returning: (n) => `A return is under way for order ${n}.`,
  too_long: (n) => `Order ${n} is too long for me to read in full.`,
  over_refunded: (n) => `Order ${n} had more refunded than was paid.`,
  refund_open: (n) =>
    `Order ${n} has a refund that gave no money back, or not yet.`,
  cancelled_unrefunded: (n) =>
    `Order ${n} was cancelled, and not all of the money went back.`,
};

export const NOT_SHOWN = "The order is no longer among those Shopify shows me.";

/** NaN for what is no whole number of cents. Never by way of a fraction. */
export function centsOf(amount: string): number {
  const [, whole, part = ""] = amount.match(/^(\d+)(?:\.(\d{0,2})0*)?$/) ?? [];
  return Number(whole + part.padEnd(2, "0"));
}
/** A whole number of cents, as Shopify writes an amount. */
export const amountOf = (cents: number) =>
  `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
type Money = ShopifyOrder["totalPriceSet"];
const cents = (money: Money) => centsOf(money.shopMoney.amount);
/** For what a row must hold and no reason can stand for. */
function whole(money: Money): number {
  const of = cents(money);
  if (Number.isNaN(of))
    throw new Error("Shopify gave an amount that is no whole number of cents");
  return of;
}
const sum = (all: number[]) => all.reduce((a, b) => a + b, 0);

/** Whether something goes out with it, or did. */
export const isParcel = ({ status }: { status: string }) =>
  !["CANCELLED", "ERROR", "FAILURE"].includes(status);

/** The number at the end of one of Shopify's ids. */
export const idOf = (gid: string) => gid.slice(gid.lastIndexOf("/") + 1);

function rowOfLine(
  line: ShopifyOrder["lineItems"]["nodes"][number],
  order: ShopifyOrder,
  taxesIncluded: boolean,
) {
  const net =
    cents(line.originalTotalSet) -
    sum(line.discountAllocations.map((d) => cents(d.allocatedAmountSet)));
  const paid = order.taxesIncluded
    ? net
    : net + sum(line.taxLines.map((t) => cents(t.priceSet)));
  const one = paid / line.quantity;
  // Taxed as this line was, so that the two prices can be compared.
  const today =
    line.variant && line.product && taxesIncluded === order.taxesIncluded
      ? Math.round((centsOf(line.variant.price) * paid) / net)
      : Number.NaN;
  const id = idOf(line.id);
  // Typed by hand, or its product is gone. It gets one that no other order has,
  // as its words can name a customer: `blank_now` finds it by this id.
  const productId = line.variant ? idOf(line.variant.id) : `line-${id}`;
  return {
    odd: !(Number.isInteger(one) && one > 0),
    product: {
      id: productId,
      sku: line.sku || null,
      name: line.name,
      category: line.product?.productType ?? "",
      priceCents: null,
      finalSale: !!line.product?.tags.some(
        (tag) => tag.toLowerCase() === "final-sale",
      ),
    },
    line: {
      id,
      orderId: idOf(order.id),
      productId,
      quantity: line.quantity,
      // An odd one is shown, rounded down. Nothing is ever paid by it.
      unitCents: Math.max(0, Math.floor(one)) || 0,
      todayCents: Number.isFinite(today) ? today : null,
    },
  };
}

/** One order of Shopify as rows of ours. Reads nothing and writes nothing. */
export function rowsOf(
  order: ShopifyOrder,
  shop: { currency: Currency; taxesIncluded: boolean },
) {
  const id = idOf(order.id);
  const totalCents = whole(order.totalPriceSet);
  const refundedCents = whole(order.totalRefundedSet);
  const items = order.lineItems.nodes;
  const lines = items.map((i) => rowOfLine(i, order, shop.taxesIncluded));

  const parcels = order.fulfillments.filter(isParcel);
  const arrived = parcels.every(
    (f) =>
      f.deliveredAt ||
      ["DELIVERED", "PICKED_UP"].includes(f.displayStatus ?? ""),
  );
  const asked = order.transactions.filter((t) =>
    ["SALE", "CAPTURE"].includes(t.kind),
  );
  const payments = asked.filter((t) => t.status === "SUCCESS");
  // One is there as soon as it is asked for. A row says that the money went
  // back, and stays for good.
  const arrivedRefunds = order.refunds.filter(
    ({ totalRefundedSet, transactions: { nodes } }) =>
      nodes.length > 0 &&
      nodes.every((t) => t.status === "SUCCESS") &&
      whole(totalRefundedSet) > 0,
  );
  const digits = payments
    .map((t) => t.paymentDetails?.number?.match(/\d{4}$/)?.[0])
    .find(Boolean);

  const found: Record<Misfit, boolean> = {
    unpaid:
      !payments.length ||
      !["PAID", "PARTIALLY_REFUNDED", "REFUNDED"].includes(
        order.displayFinancialStatus ?? "",
      ) ||
      (payments.length === 1 && cents(payments[0].amountSet) !== totalCents),
    // Before cash on delivery is paid, only the try says that it is that.
    not_online:
      order.sourceName === "pos" ||
      (payments.length ? payments : asked).some(
        (t) => t.manualPaymentGateway || t.gateway === "cash",
      ),
    several_payments: payments.length > 1,
    gift_card:
      items.some((i) => i.isGiftCard) ||
      payments.some((t) =>
        ["gift_card", "shopify_store_credit"].includes(t.gateway ?? ""),
      ),
    several_parcels: parcels.length > 1,
    part_unsent:
      parcels.length > 0 && items.some((i) => i.unfulfilledQuantity > 0),
    other_currency:
      order.currencyCode !== shop.currency ||
      order.presentmentCurrencyCode !== shop.currency,
    odd_price: lines.some((l) => l.odd),
    edited: order.edited,
    duties:
      items.some((i) => i.duties.length > 0) ||
      [
        order.currentTotalDutiesSet,
        order.originalTotalDutiesSet,
        order.currentTotalAdditionalFeesSet,
        order.originalTotalAdditionalFeesSet,
      ].some((money) => money && cents(money) !== 0),
    returning: [
      "IN_PROGRESS",
      "RETURN_REQUESTED",
      "INSPECTION_COMPLETE",
    ].includes(order.returnStatus),
    too_long:
      order.lineItems.pageInfo.hasNextPage ||
      order.transactions.length >= most.payments ||
      order.fulfillments.length >= most.parcels ||
      order.refunds.length >= most.refunds ||
      order.refunds.some(
        (r) =>
          r.refundLineItems.nodes.length >= most.refundLines ||
          r.transactions.nodes.length >= most.refundPayments,
      ),
    over_refunded: refundedCents > totalCents,
    refund_open: arrivedRefunds.length < order.refunds.length,
    // Everything here takes a cancelled order for one that was refunded.
    cancelled_unrefunded:
      !!order.cancelledAt &&
      refundedCents < sum(payments.map((t) => cents(t.amountSet))),
  };
  const misfit = misfits.filter((m) => found[m]);

  return {
    order: {
      id,
      number: order.number,
      status: order.cancelledAt
        ? ("cancelled" as const)
        : !parcels.length
          ? ("processing" as const)
          : arrived
            ? ("delivered" as const)
            : ("in_transit" as const),
      totalCents,
      refundedCents,
      cardLast4: digits ?? null,
      orderedAt: new Date(order.processedAt),
      misfit: misfit.length ? misfit : null,
    },
    products: lines.map((l) => l.product),
    lines: lines.map((l) => l.line),
    shipments: parcels.map((f) => ({
      id: idOf(f.id),
      orderId: id,
      carrier: f.trackingInfo[0]?.company || null,
      dueAt: f.estimatedDeliveryAt ? new Date(f.estimatedDeliveryAt) : null,
      deliveredAt: f.deliveredAt ? new Date(f.deliveredAt) : null,
    })),
    refunds: arrivedRefunds.map((r) => ({
      id: idOf(r.id),
      orderId: id,
      kind: "refund" as const,
      amountCents: whole(r.totalRefundedSet),
      lines: r.refundLineItems.nodes.map((l) => ({
        lineId: idOf(l.lineItem.id),
        quantity: l.quantity,
      })),
      createdAt: new Date(r.processedAt),
      note: r.note,
    })),
  };
}
export type Rows = ReturnType<typeof rowsOf>;
