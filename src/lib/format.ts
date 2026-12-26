import type { When } from "@/memory/answers";
import type { Proposal } from "@/shop/actions";

const money = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});
const date = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const time = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "UTC",
});
const dayAndMonth = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  timeZone: "UTC",
});
const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const DAY = 86_400_000;

export const dollars = (cents: number) => money.format(cents / 100);
/** Without the cents when there are none, as in "$1,000" and "$12.50". */
export const shortDollars = (cents: number) =>
  dollars(cents).replace(/\.00$/, "");
export const rupees = (paise: number) => inr.format(paise / 100);
/**
 * An amount a person typed, in cents: "42", "42.5", "$42" or "1,000.50". Null
 * for anything else. A comma only ever groups thousands, so "100,50" is never
 * read as $10,050.
 */
export function centsIn(text: string): number | null {
  const [, plain] =
    text
      .trim()
      .match(
        /^\$?((?:\d{1,7}|[1-9]\d{0,2},\d{3}|[1-9],\d{3},\d{3})(?:\.\d{1,2})?)$/,
      ) ?? [];
  return plain === undefined
    ? null
    : Math.round(Number(plain.replaceAll(",", "")) * 100);
}

/** What a person's answer did, as in "Sam approved this". */
export const verbs = {
  approve: "approved",
  change: "changed and approved",
  decline: "declined",
  take_over: "took over",
};
/** The same on an ask that may have had no draft: then there was none to change. */
export const didWhat = (choice: keyof typeof verbs, drafted: boolean) =>
  choice === "change" && !drafted ? "finished" : verbs[choice];
/** Shepley writes to no customer. Said of a reply on a ticket sent with a key. */
export const passesOn = "Your own system passes this on to the customer.";
export const day = (d: Date) => date.format(d);
/** As in "24 December, 13:05 (UTC)". */
export const moment = (d: Date) =>
  `${dayAndMonth.format(d)}, ${time.format(d)} (UTC)`;

/** Calendar days between the promised and the actual day. Never negative. */
export const daysLate = (due: Date, arrived: Date) =>
  Math.max(0, Math.floor(+arrived / DAY) - Math.floor(+due / DAY));

export const actionNames: Record<Proposal["action"], string> = {
  refund: "Refund",
  store_credit: "Store credit",
  replacement: "Replacement",
  return_label: "Return label",
  cancel_order: "Cancel the order",
  reply_only: "Reply only",
};
const list = new Intl.ListFormat("en-GB", { type: "disjunction" });
/** What a saved answer lets through, as in "Refund or replacement". */
export const actionsInWords = (actions: Proposal["action"][]) =>
  list.format(
    actions.map((a, i) => (i ? actionNames[a].toLowerCase() : actionNames[a])),
  );

export const actionNouns: Record<Proposal["action"], string> = {
  refund: "refund",
  store_credit: "store credit",
  replacement: "replacement",
  return_label: "return label",
  cancel_order: "cancellation",
  reply_only: "reply",
};
/** What saying an answer was wrong leaves as it is on that case. */
export const leftAsIs = (
  action: Proposal["action"],
  state: "done" | "in_doubt",
) =>
  state === "done"
    ? `The ${actionNouns[action]} on this case is not taken back.`
    : `The ${actionNouns[action]} on this case may or may not have gone through. This does not change it.`;

export const plural = (n: number, one: string) =>
  `${n} ${one}${n === 1 ? "" : "s"}`;

export const intentWords: Record<NonNullable<When["intent"]>, string> = {
  damaged_or_wrong: "the customer says it came damaged or wrong",
  changed_mind: "the customer changed their mind",
  delivery: "the customer asks about a delivery",
  cancel: "the customer wants to cancel",
  price: "the customer asks about a price",
  other: "the customer asks for something else",
};
export const statusWords: Record<NonNullable<When["orderStatus"]>, string> = {
  processing: "Being packed",
  in_transit: "On its way",
  delivered: "Delivered",
  cancelled: "Cancelled",
};
/** A saved answer's conditions, as in "when the parcel was at least 1 day late". */
export function whenInWords(w: When): string {
  const parts = [
    w.intent && intentWords[w.intent],
    w.daysLateAtLeast !== null &&
      `the parcel was at least ${plural(w.daysLateAtLeast, "day")} late`,
    w.daysSinceDeliveryAtMost !== null &&
      `it was reported within ${plural(w.daysSinceDeliveryAtMost, "day")} of delivery`,
    w.daysSinceOrderAtMost !== null &&
      `it was reported within ${plural(w.daysSinceOrderAtMost, "day")} of ordering`,
    w.orderStatus && `the order is ${statusWords[w.orderStatus].toLowerCase()}`,
    w.category && `the product type is ${w.category}`,
  ].filter((p) => typeof p === "string");
  return parts.length
    ? `when ${parts.join(" and ")}`
    : "whenever this question comes up";
}
