import type { When } from "@/memory/answers";
import type { Proposal } from "@/shop/actions";
import type { Currency } from "@/shop/store";

const grouped: Record<Currency, Intl.NumberFormat> = {
  USD: new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }),
  INR: new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" }),
};
/** What stands before an amount, also in a field. */
export const signs: Record<Currency, string> = { USD: "$", INR: "₹" };
/** And in words, for who only hears the page. */
export const currencyNames: Record<Currency, string> = {
  USD: "US dollars",
  INR: "Indian rupees",
};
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
const longDate = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const inr = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const DAY = 86_400_000;

/** An amount of a shop for a screen or a mail, as in "$1,234.50" and "₹1,23,456.50". */
export const money = (cents: number, currency: Currency) =>
  grouped[currency].format(cents / 100);
/** Without the cents when there are none, as in "$1,000" and "$12.50". */
export const shortMoney = (cents: number, currency: Currency) =>
  money(cents, currency).replace(/\.00$/, "");
/**
 * In a sentence of the gate or a question: "$1234.50", which never had commas
 * there, and "₹1,23,456.50", as a price in rupees soon has seven digits.
 */
export const moneyInText = (cents: number, currency: Currency) =>
  currency === "USD" ? `$${(cents / 100).toFixed(2)}` : money(cents, currency);
/**
 * For what is in dollars for good: what the models cost, the sample shop's list
 * of orders and this site's own pages.
 */
export const dollars = (cents: number) => money(cents, "USD");
/** What a plan costs. It has no paise. */
export const rupees = (paise: number) => inr.format(paise / 100);
const typed: Record<Currency, RegExp> = {
  USD: /^\$?((?:\d{1,7}|[1-9]\d{0,2},\d{3}|[1-9],\d{3},\d{3})(?:\.\d{1,2})?)$/,
  // Grouped by lakhs, as in 1,50,000, or by thousands, as in 150,000.
  INR: /^(?:(?:₹|Rs\.?)\s?)?((?:\d{1,8}|[1-9]\d?(?:,\d{2})*,\d{3}|[1-9]\d{0,2}(?:,\d{3})+)(?:\.\d{1,2})?)$/i,
};
/** The most that a column of the database holds. */
const MOST = 2_147_483_647;
/**
 * An amount a person typed, in cents: "42", "42.5", "$42" or "1,000.50". Null
 * for anything else, and for more than can be stored. A comma only ever groups,
 * so "100,50" is never read as $10,050.
 */
export function centsIn(text: string, currency: Currency): number | null {
  const [, plain] = text.trim().match(typed[currency]) ?? [];
  if (plain === undefined) return null;
  const cents = Math.round(Number(plain.replaceAll(",", "")) * 100);
  return cents <= MOST ? cents : null;
}

/** What a person's answer did, as in "Sam approved this". */
export const verbs = {
  approve: "approved",
  change: "changed and approved",
  decline: "declined",
  take_over: "took over",
  went_out: "said that it went out",
};
/** The same on an ask that may have had no draft: then there was none to change. */
export const didWhat = (
  choice: keyof typeof verbs,
  drafted: boolean,
  /** It was their word for what staff do in Shopify, and no approval. */
  saidDone = false,
  /** It was asked whether something went out. */
  inDoubt = false,
) =>
  inDoubt && choice === "take_over"
    ? "said that it didn't go out"
    : saidDone
      ? `${choice === "change" && drafted ? "changed it and " : ""}said it is done in Shopify`
      : choice === "change" && !drafted
        ? "finished"
        : verbs[choice];
/** Shepley writes to no customer. Who passes a reply on, by how its ticket came. */
export const passesOn = {
  api: "Your own system passes this on to the customer.",
  typed:
    "Shepley sends your customer nothing. You copy the reply when the case is done.",
};
/** The same under the reply itself, once it is there to be passed on. */
export const underReply = {
  ...passesOn,
  typed:
    "Shepley sends your customer nothing. Copy the reply and send it yourself.",
};
export const day = (d: Date) => date.format(d);
/** As in "3 October 2026". */
export const longDay = (d: Date) => longDate.format(d);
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
/** What a copy, or a look at Shopify, found of something that nobody answered yet. */
export const shownNow = (action: Proposal["action"]) =>
  `Shopify shows this ${actionNouns[action]} now.`;

/** What saying an answer was wrong leaves as it is on that case. */
export const leftAsIs = (
  action: Proposal["action"],
  state: "done" | "in_doubt",
) =>
  state === "done"
    ? `The ${actionNouns[action]} on this case is not taken back.`
    : `The ${actionNouns[action]} on this case may or may not have gone through. This does not change it.`;

/** What stands for a customer whose name was deleted. */
export const DELETED = "Deleted";
/** A case by its subject, or by what is left to say once that was deleted. */
export const caseName = (subject: string | null, inside = false) =>
  subject || `${inside ? "a" : "A"} case whose messages were deleted`;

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
