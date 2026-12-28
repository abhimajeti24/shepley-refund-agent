import type { GateResult } from "@/gate/gate";
import { kinds, type OpenQuestion } from "@/memory/questions";
import type { Proposal } from "@/shop/actions";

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
const dollars = (cents: number | null) => `$${((cents ?? 0) / 100).toFixed(2)}`;
/** What a proposal would do to the order, like "Refund $84.00 on order 10482". */
function act(p: Proposal): string {
  const order = `order ${p.orderNumber}`;
  return {
    refund: `Refund ${dollars(p.amountCents)} on ${order}`,
    store_credit: `Give ${dollars(p.amountCents)} in store credit`,
    replacement: `Send a replacement for ${order}`,
    return_label: `Send a return label for ${order}`,
    cancel_order: `Cancel ${order} and refund ${dollars(p.amountCents)}`,
    reply_only: "Reply without changing anything",
  }[p.action];
}

/** What a proposal would do, for the person deciding. */
export const inWords = (p: Proposal) => `${act(p)}, and reply: "${p.reply}"`;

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
): Question {
  const open = verdict.result === "ask" ? verdict.open : undefined;
  return {
    proposalId: p.id,
    rule: verdict.result === "act" ? "facts_changed" : verdict.rule,
    question:
      verdict.result === "refuse"
        ? "The shop would refuse this. What should happen?"
        : `${act(p)}?`,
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
    wouldDo: inWords(p),
    open,
  };
}
