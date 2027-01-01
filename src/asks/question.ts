import type { GateResult } from "@/gate/gate";
import { actionNouns, moment, moneyInText } from "@/lib/format";
import { kinds, type OpenQuestion } from "@/memory/questions";
import type { Proposal } from "@/shop/actions";
import { doneByHand } from "@/shop/by-hand";
import type { Seen, Sent } from "@/shop/sent";
import { currencyIn, type Store } from "@/shop/store";
import { noteOf } from "@/shopify/act";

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

/**
 * For something that was sent, and nobody knows what became of it. The step that
 * asks looks in Shopify first and fills this in, with `why` as the first line.
 */
export const doubt = (proposalId: string, why?: string): Question => ({
  proposalId,
  rule: "in_doubt",
  question: "",
  found: why ? [why] : [],
  wouldDo: "",
});

/** How a line ends that found an order cancelled, and its money maybe not back. */
export const NOT_ALL_BACK =
  "the order as cancelled, but not by whom, or not with all of its money back.";

/** That question once Shopify was looked at. It says no more than is known. */
export function inDoubt(
  { id, p, sentAt }: Sent,
  why: string[],
  /** What Shopify showed, when, and the order's refunds if they were copied. */
  look: { seen: Seen; at: Date; refundedCents: number | null },
  shop: Shop,
): Question {
  const { seen, at, refundedCents } = look;
  const amount = (cents: number) => moneyInText(cents, currencyIn(shop));
  const cancels = p.action === "cancel_order";
  const order = `order ${p.orderNumber}`;
  const what = cancels
    ? `cancelling ${order} and refunding ${amount(p.amountCents ?? 0)}`
    : `a refund of ${amount(p.amountCents ?? 0)} on ${order}`;
  const looked = `I looked again on ${moment(at)}. Shopify showed`;
  const blind = `I tried to look again on ${moment(at)}, but Shopify`;
  const found = {
    nothing: cancels
      ? `${looked} the order as not cancelled. That can still change.`
      : `${looked} no refund of mine on this order. It can still turn up.`,
    under_way: cancels
      ? `${looked} the order as cancelled, with money still on its way back.`
      : `${looked} the refund, with its money still on the way.`,
    unfinished: cancels
      ? `${looked} ${NOT_ALL_BACK}`
      : `${looked} the refund, but no payment with it.`,
    other: cancels
      ? `${looked} the order as cancelled for another case, or no longer showed it.`
      : `${looked} something that doesn't fit: a refund that failed or isn't as it was approved, or an order I can't read in full.`,
    not_ours: `Order ${p.orderNumber} was cancelled, but not by me.`,
    away: `${blind} didn't answer. So I don't know what it shows now.`,
    gone: `${blind} no longer lets me in. So I don't know what it shows now.`,
    // Then nobody is asked.
    done: "",
  }[typeof seen === "object" ? "done" : seen];
  return {
    proposalId: p.id,
    rule: "in_doubt",
    question: `I can't tell whether this ${actionNouns[p.action]} went out. Please look in Shopify.`,
    found: [
      ...(sentAt ? [`I started this on ${moment(sentAt)}: ${what}.`] : []),
      ...why,
      found,
      ...(refundedCents === null
        ? []
        : [`${amount(refundedCents)} of this order was refunded in all.`]),
      `What I do in Shopify has this note: ${noteOf(id)}`,
    ],
    wouldDo: inWords(p, shop),
  };
}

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
