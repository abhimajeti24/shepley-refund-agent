import type { AskDetail } from "@/asks/queries";
import { day, daysLate } from "@/lib/format";
import { type Book, clauseText } from "@/shop/policy";
import { byPerson } from "./by-hand";

export const gateRules = new Set([
  "refused",
  "citation",
  "own_clause",
  "over_limit",
  "always_ask",
  "volume",
  "late_parcel",
  "facts_changed",
  "missing_fact",
  "suspicious_message",
  "checker",
  "policy_silent",
  "policy_conflict",
  "final_sale_damage",
  "person_decides",
  "answer_misused",
  "off_record",
  "declined",
  "no_due_date",
  "real_shop",
]);
export const reasonWords: Record<string, string> = {
  undone: "You stopped this before it went out.",
  unable: "The shop couldn't carry this out.",
  taken_back: "You stopped this before the case closed.",
  not_closed: "Something else on this case may have gone out.",
  broken: "I couldn't finish this one.",
  in_doubt: "I don't know what became of it, and I won't send it again.",
  model_unavailable: "I can't go on without one.",
  over_limit: "It's above what I may do alone.",
  policy_silent: "The policy doesn't cover this.",
  policy_conflict: "The policy says two different things here.",
  late_parcel:
    "The parcel was late, and the policy doesn't say how that counts.",
  final_sale_damage: "A final-sale item came damaged.",
  person_decides: "The policy leaves this to a person.",
  answer_misused: "A saved answer didn't fit.",
  missing_fact: "Something I need isn't in the order.",
  suspicious_message: "The message reads like it's trying to instruct me.",
  more_than_one_action: "It needs more than one action.",
  stuck: "I got stuck on this one.",
  recording_over: "This case plays a recording, and there is no more of it.",
  shopify_down: "I can't work on an order I can't check.",
  store_gone: "I can't read this shop's orders any more.",
  site_stopped: "I was stopped before I could carry this out.",
  ai_stopped: "My AI was stopped when I needed it for this case.",
  no_allowance: "I had no AI to go on with.",
  does_not_fit: "Some orders are of a kind I can't work on.",
  unseen_order: "I can only work on orders that Shopify shows me.",
};

/** What stands over the proposal of an ask, true whoever made it. */
export function headingOf({
  ask,
  proposal,
}: Pick<AskDetail, "ask" | "proposal">): string {
  if (ask.rule === "undone" || ask.rule === "taken_back")
    return "What was stopped";
  if (ask.rule === "not_closed") return "What was done in Shopify";
  if (ask.rule === "unable") return "What was tried";
  if (ask.rule === "in_doubt") return "What may have gone out";
  return proposal && byPerson(proposal)
    ? "What was chosen"
    : "What I\u2019d do";
}

/** Gate asks carry their reason in `found`; the agent's own carry facts there. */
function reasons(ask: AskDetail["ask"]) {
  const fromGate = ask.proposalId !== null && gateRules.has(ask.rule);
  return {
    why: fromGate
      ? ask.found
      : [reasonWords[ask.rule] ?? "It needs a person's answer."],
    found: fromGate ? [] : ask.found,
  };
}

/** The clauses a draft cites, each once, with what the policy of its case says in it. */
export const citedWords = (clauses: string[], book: Book): string[] =>
  [...new Set(clauses)].flatMap((id) => {
    const words = clauseText(id, book);
    return words ? [`${id} ${words}`] : [];
  });

/**
 * What an ask says beside its question: why it stopped, what it found, with the
 * order's days first, and the clauses its draft cites.
 */
export function askWords(d: AskDetail): {
  why: string[];
  found: string[];
  cited: string[];
} {
  const { why, found } = reasons(d.ask);
  const { order } = d;
  const shipment = order?.shipment;
  const days: string[] = [];
  if (order)
    days.push(`Ordered ${day(order.orderedAt)}, reported ${day(d.reported)}`);
  if (shipment) {
    const { dueAt, deliveredAt } = shipment;
    const late = dueAt && deliveredAt ? daysLate(dueAt, deliveredAt) : 0;
    const due = dueAt ? `Due ${day(dueAt)}` : "Due date not given by Shopify";
    const arrived = deliveredAt
      ? `delivered ${day(deliveredAt)}`
      : order.status === "delivered"
        ? "delivered on a day Shopify doesn't give"
        : "not delivered yet";
    const after =
      late > 0 ? `, ${late} ${late === 1 ? "day" : "days"} late` : "";
    days.push(`${due}, ${arrived}${after}`);
  }
  return { why, found: [...days, ...found], cited: d.cited };
}
