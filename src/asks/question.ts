import type { GateResult } from "@/gate/gate";
import { moneyInText } from "@/lib/format";
import { kinds, type OpenQuestion } from "@/memory/questions";
import type { Proposal } from "@/shop/actions";
import { doneByHand } from "@/shop/by-hand";
import { currencyIn, type Store } from "@/shop/store";

/** Stands before what changed on the order, in what an ask found. */
export const orderChanged = "The order changed while this waited:";

/** A question for a person, before it is stored. */
export type Question = {
  proposalId: string | null;
  rule: string;
  question: string;
  found: string[];
  wouldDo: string;
  open?: OpenQuestion[];
};
/** The store it is asked about, or null in a sample shop. */
type Shop = Pick<Store, "currency"> | null;
/**
 * What a proposal would do to the order, like "Refund $84.00 on order 10482". Of
 * what staff of a store do themselves it says where.
 */
function act(p: Proposal, shop: Shop): string {
  const order = `order ${p.orderNumber}`;
  const amount = moneyInText(p.amountCents ?? 0, currencyIn(shop));
  const words = {
    refund: `Refund ${amount} on ${order}`,
    store_credit: `Give ${amount} in store credit`,
    replacement: `Send a replacement for ${order}`,
    return_label: `Send a return label for ${order}`,
    cancel_order: `Cancel ${order} and refund ${amount}`,
    reply_only: "Reply without changing anything",
  }[p.action];
  return shop && doneByHand(p.action) ? `${words} in Shopify` : words;
}

/** What a proposal would do, for the person deciding. */
export const inWords = (p: Proposal, shop: Shop) =>
  `${act(p, shop)}, and reply: "${p.reply}"`;

/** Rule 9 says itself what is open, and after it nothing is. */
const fromRule9 = new Set<string>([
  ...kinds,
  "answer_misused",
  "declined",
  "no_due_date",
  "real_shop",
]);

/** The gate's verdict on a proposal as a question for a person. */
export function questionFor(
  p: Proposal & { id: string },
  verdict: GateResult,
  found: string[],
  shop: Shop,
): Question {
  const open = verdict.result === "ask" ? verdict.open : undefined;
  return {
    proposalId: p.id,
    rule: verdict.result === "act" ? "facts_changed" : verdict.rule,
    question:
      verdict.result === "refuse"
        ? "The shop would refuse this. What should happen?"
        : `${act(p, shop)}?`,
    found:
      verdict.result === "act"
        ? found
        : [
            ...found,
            ...(verdict.result === "ask" ? (verdict.found ?? []) : []),
            ...(fromRule9.has(verdict.rule) ? [] : (open ?? [])).map(
              (q) => q.what,
            ),
            verdict.why,
          ],
    wouldDo: inWords(p, shop),
    open,
  };
}
