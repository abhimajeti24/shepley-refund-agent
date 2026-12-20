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
