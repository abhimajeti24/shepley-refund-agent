import type { AskDetail } from "@/asks/queries";
import { day, daysLate } from "@/lib/format";
import { builtIn, clauseText } from "@/shop/policy";

const gateRules = new Set([
  "refused",
  "citation",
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
  "declined",
]);
const reasonWords: Record<string, string> = {
  undone: "You stopped this before it went out.",
  unable: "The shop couldn't carry this out.",
  broken: "I couldn't finish this one.",
  model_unavailable:
    "No model is connected yet, so I couldn't read this case myself.",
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
};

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

/** The clauses a draft cites, each once, with what the policy says in it. */
export const citedWords = (clauses: string[] | undefined): string[] =>
  [...new Set(clauses)].flatMap((id) => {
    const words = clauseText(id, builtIn);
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
  const { order, proposal } = d;
  const shipment = order?.shipment;
  const days: string[] = [];
  if (order)
    days.push(`Ordered ${day(order.orderedAt)}, reported ${day(d.reported)}`);
  if (shipment) {
    const late = shipment.deliveredAt
      ? daysLate(shipment.dueAt, shipment.deliveredAt)
      : 0;
    const arrived = shipment.deliveredAt
      ? `delivered ${day(shipment.deliveredAt)}`
      : "not delivered yet";
    const after =
      late > 0 ? `, ${late} ${late === 1 ? "day" : "days"} late` : "";
    days.push(`Due ${day(shipment.dueAt)}, ${arrived}${after}`);
  }
  return {
    why,
    found: [...days, ...found],
    cited: citedWords(proposal?.clauses),
  };
}
