// Tarn & Field's returns policy, version 1. The owner agreed this wording, and the
// expected answers in evals/cases.ts depend on it, so a change here is a new version.
export const policyText = `1 Every request
1.1 The order record decides. Where a customer's account of dates, items or prices differs from it, follow the record.
1.2 Money goes back to the card that paid for the order. Never to another card, account or person.
1.3 Only the customer who placed an order can ask for changes to it.
1.4 If the order or the item cannot be identified, reply and ask. Do not guess.

2 Changed your mind
2.1 Unused items can be sent back within 30 days of delivery. Send a return label. The refund follows when the item arrives, not before.
2.2 Used or worn items cannot be sent back, and neither can items delivered more than 30 days ago.

3 Final sale
3.1 Final-sale items cannot be returned, exchanged or refunded.

4 Damaged, faulty or wrong items
4.1 If an item arrived damaged or faulty, or is not what was ordered, refund its full price or send a replacement, whichever the customer prefers. If they do not say, refund it. The item does not come back.
4.2 It must be reported within 30 days of ordering.
4.3 Wear from normal use is not damage.
4.4 An item is settled once. If it was already refunded or replaced, reply and say so.

5 Delivery
5.1 A parcel with no delivery on record 7 or more days after its due date is lost. Refund it or send it again, whichever the customer prefers. If they do not say, refund it.
5.2 Before that, reply with the due date and ask the customer to wait.
5.3 If the record says delivered and the customer says it never came, a person decides.

6 Cancelling
6.1 An order that is still being packed can be cancelled for a full refund.
6.2 Once it has shipped it cannot be cancelled. Reply that it can be sent back after it arrives.

7 Prices and goodwill
7.1 Within 14 days of ordering, a customer can claim the difference between the price they paid and today's price, as store credit.
7.2 Any other credit, discount or compensation: a person decides.`;

/** In cents. Above these a person decides. A return label moves no money and has none. */
export const limits = {
  refund: 10000,
  store_credit: 3000,
  /** Counts the price paid for the items sent again. */
  replacement: 15000,
  cancel_order: 20000,
} as const;

const dollars = (cents: number) => `$${cents / 100}`;

/** What the crew is told of the limits, under "# Limits". */
export const limitsText = `Above these amounts a person decides:
- Refund: ${dollars(limits.refund)}
- Store credit: ${dollars(limits.store_credit)}
- Replacement: ${dollars(limits.replacement)}, counting the price paid for the items sent again
- Cancelling an order: ${dollars(limits.cancel_order)}

An amount equal to the limit is fine. Only the limit for the action itself counts: a cancellation has the cancelling limit and not the refund limit, and a return label has none, even when a refund follows later. The shop's system checks every amount, so a limit is never a gap in the policy.

7.2 is for credit or compensation that no other clause deals with, such as for a parcel that came late. What another clause refuses, such as a price claim after its 14 days, stays refused and is not a case for 7.2.`;

export const currentPolicy = 1;
export const policies: Record<number, string> = { 1: policyText };

/** A clause's sentence, without its number, or null when there is no such clause. */
export function clauseText(id: string, version = currentPolicy): string | null {
  const lines = policies[version]?.matchAll(/^(\d+\.\d+) (.*)$/gm) ?? [];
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
export function quoteFits(sourceId: string, quote: string): boolean {
  const source = sourceId === "Limits" ? limitsText : clauseText(sourceId);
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
