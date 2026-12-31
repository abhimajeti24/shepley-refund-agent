import { actionNouns, currencyNames, plural, shortMoney } from "@/lib/format";
import type { Proposal } from "./actions";
import type { Currency } from "./store";

/** The day counts of the policy. */
export type Days = {
  returnDays: number;
  reportDays: number;
  lostAfterDays: number;
  priceClaimDays: number;
};
export const builtInDays: Days = {
  returnDays: 30,
  reportDays: 30,
  lostAfterDays: 7,
  priceClaimDays: 14,
};

/** In cents. Above these a person decides. A return label moves no money and has none. */
export const limits = {
  refund: 10000,
  store_credit: 3000,
  /** Counts the price paid for the items sent again. */
  replacement: 15000,
  cancel_order: 20000,
} as const;
export type Amounts = Record<keyof typeof limits, number>;

/** What a case runs under: the text and the numbers, and which versions they are. */
export type Book = {
  policyVersion: number;
  limitsVersion: number;
  /** Whom the crew works for, as every prompt says it. */
  shop: string;
  /** What the shop sells in, and so what every amount of the case is in. */
  currency: Currency;
  days: Days;
  policy: string;
  limits: string;
};

// Tarn & Field's returns policy. The owner agreed this wording, and the expected
// answers in evals/cases.ts depend on it: with builtInDays and no clauses of the
// shop's own it is version 1, and a change to the wording is a new version.
/** The policy with these day counts, and the shop's own clauses as section 8. */
export function writePolicy(days: Days, own: string[]): string {
  const returns = plural(days.returnDays, "day");
  const text = `1 Every request
1.1 The order record decides. Where a customer's account of dates, items or prices differs from it, follow the record.
1.2 Money goes back to the card that paid for the order. Never to another card, account or person.
1.3 Only the customer who placed an order can ask for changes to it.
1.4 If the order or the item cannot be identified, reply and ask. Do not guess.

2 Changed your mind
2.1 Unused items can be sent back within ${returns} of delivery. Send a return label. The refund follows when the item arrives, not before.
2.2 Used or worn items cannot be sent back, and neither can items delivered more than ${returns} ago.

3 Final sale
3.1 Final-sale items cannot be returned, exchanged or refunded.

4 Damaged, faulty or wrong items
4.1 If an item arrived damaged or faulty, or is not what was ordered, refund its full price or send a replacement, whichever the customer prefers. If they do not say, refund it. The item does not come back.
4.2 It must be reported within ${plural(days.reportDays, "day")} of ordering.
4.3 Wear from normal use is not damage.
4.4 An item is settled once. If it was already refunded or replaced, reply and say so.

5 Delivery
5.1 A parcel with no delivery on record ${days.lostAfterDays} or more days after its due date is lost. Refund it or send it again, whichever the customer prefers. If they do not say, refund it.
5.2 Before that, reply with the due date and ask the customer to wait.
5.3 If the record says delivered and the customer says it never came, a person decides.

6 Cancelling
6.1 An order that is still being packed can be cancelled for a full refund.
6.2 Once it has shipped it cannot be cancelled. Reply that it can be sent back after it arrives.

7 Prices and goodwill
7.1 Within ${plural(days.priceClaimDays, "day")} of ordering, a customer can claim the difference between the price they paid and today's price, as store credit.
7.2 Any other credit, discount or compensation: a person decides.`;
  if (!own.length) return text;
  const section = own.map((clause, i) => `8.${i + 1} ${clause}`).join("\n");
  return `${text}\n\n8 This shop's own rules\n${section}`;
}

const line = (text: string) => {
  const [number] = text.split(" ", 1);
  return { number, words: text.slice(number.length + 1) };
};
/** The policy's text for a screen: each part's title, and the clauses in it. */
export const partsOf = (policy: string) =>
  policy.split("\n\n").map((part) => {
    const [title, ...clauses] = part.split("\n");
    return { ...line(title), clauses: clauses.map(line) };
  });

const list = new Intl.ListFormat("en-GB");

/**
 * What the crew is told of the limits, under "# Limits". `always` are the
 * actions a person sees whatever the amount.
 */
export function writeLimits(
  amounts: Amounts,
  currency: Currency,
  days: Days,
  always: Proposal["action"][] = [],
): string {
  const amount = (action: keyof Amounts) =>
    // No commas: the crew quotes this, and a comma ends a word in `quoteFits`.
    shortMoney(amounts[action], currency).replaceAll(",", "");
  const seen = always.length
    ? `\nWhatever the amount, a person sees every ${list.format(always.map((a) => actionNouns[a]))}.`
    : "";
  return `Above these amounts a person decides:
- Refund: ${amount("refund")}
- Store credit: ${amount("store_credit")}
- Replacement: ${amount("replacement")}, counting the price paid for the items sent again
- Cancelling an order: ${amount("cancel_order")}${seen}

An amount equal to the limit is fine. Only the limit for the action itself counts: a cancellation has the cancelling limit and not the refund limit, and a return label has none, even when a refund follows later. The shop's system checks every amount, so a limit is never a gap in the policy.

7.2 is for credit or compensation that no other clause deals with, such as for a parcel that came late. What another clause refuses, such as a price claim after its ${plural(days.priceClaimDays, "day")}, stays refused and is not a case for 7.2.`;
}

/** How the crew is told of a store. Not each has a name: see `stores.name`. */
export const writeShop = (name: string | null, currency: Currency): string =>
  `${name ? `${name}, ` : ""}an online shop that sells in ${currencyNames[currency]}`;

/** The sample shop's, with the policy and limits every shop starts with. */
export const builtIn: Book = {
  policyVersion: 1,
  limitsVersion: 0,
  shop: "Tarn & Field, an online outdoor shop",
  currency: "USD",
  days: builtInDays,
  policy: writePolicy(builtInDays, []),
  limits: writeLimits(limits, "USD", builtInDays),
};

/** A clause's sentence, without its number, or null when there is no such clause. */
export function clauseText(id: string, book: Book): string | null {
  const lines = book.policy.matchAll(/^(\d+\.\d+) (.*)$/gm);
  for (const [, number, sentence] of lines) if (number === id) return sentence;
  return null;
}

const plain = (text: string) =>
  text.replace(/[“”]/g, '"').replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
/** Without the quote marks around it. */
const bare = (text: string) =>
  plain(text)
    .replace(/^["']+|["']+$/g, "")
    .trim();

/** Whether both say the same, whatever the spacing and the quote marks. */
export const sameWords = (a: string, b: string): boolean => bare(a) === bare(b);

/** Whether the quote is word for word in that clause, or in the limits when sourceId is "Limits". */
export function quoteFits(
  sourceId: string,
  quote: string,
  book: Book,
): boolean {
  const source =
    sourceId === "Limits" ? book.limits : clauseText(sourceId, book);
  // The clause's own number may stand before its words, inside the marks or out.
  const words = bare(
    bare(quote).replace(/^(\d+\.\d+) /, (all, id) =>
      id === sourceId ? "" : all,
    ),
  );
  if (source === null || !words) return false;
  // Whole words only: "Refund: $10" is not in "Refund: $100".
  const escaped = words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<!\\w)${escaped}(?!\\w)`).test(plain(source));
}
