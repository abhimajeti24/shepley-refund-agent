import type { z } from "zod";
import { type CrewTurn, parse } from "@/crew/call";
import { IntakeForm, Verdict, WorkerResult } from "@/crew/forms";
import { type Note, SAVED_ANSWERS } from "@/crew/noted";
import { ANSWER, quoted } from "@/crew/workers";
import { dollars } from "@/lib/format";
import type { Shown } from "@/memory/answers";
import { Proposal } from "@/shop/actions";
import { builtIn, clauseText } from "@/shop/policy";

/** One row of the timeline, with what it rests on under it. */
export type Row = { text: string; quote?: string; details?: string[] };

const list = new Intl.ListFormat("en-GB");

/** What a proposal would do, after "Proposed" or "Drafted". */
export function proposed(
  p: Pick<Proposal, "action" | "amountCents" | "orderNumber" | "clauses">,
) {
  const amount = dollars(p.amountCents ?? 0);
  const what = {
    refund: `a refund of ${amount}`,
    store_credit: `${amount} in store credit`,
    replacement: `a replacement for order ${p.orderNumber}`,
    return_label: `a return label for order ${p.orderNumber}`,
    cancel_order: `cancelling order ${p.orderNumber} with a refund of ${amount}`,
    reply_only: "a reply without changing anything",
  }[p.action];
  return p.clauses.length ? `${what} under ${list.format(p.clauses)}` : what;
}

const asksFor: Record<string, string> = {
  records: "asked Records",
  policy: "asked Policy",
  draft: "asked for a draft",
  ask_person: "asked a person",
};

/** A role's answer in words. A recorded one that doesn't fit its form is only named. */
function said<T>(
  turn: CrewTurn,
  schema: z.ZodType<T>,
  words: (value: T) => Row,
  otherwise: string,
): Row {
  const answer = parse(turn.content, schema);
  return answer ? words(answer.value) : { text: `${otherwise} answered` };
}

const worked = ({ findings, unknowns }: WorkerResult) => [
  ...findings.map((f) => f.claim),
  ...unknowns.map((u) => `Could not settle: ${u.what}`),
];

/**
 * The crew's events in words. Give it every one in order, because the orders
 * Records read belong to its answer. Null for what another row already says.
 */
export function crewRows() {
  let orders: unknown[] = [];
  // Null for crew-0579281e, which showed Policy none and checked no quote.
  let handed: Shown[] | null = null;

  const turned = (turn: CrewTurn): Row => {
    switch (turn.role) {
      case "intake":
        return said(
          turn,
          IntakeForm,
          ({ claims, steering }) => ({
            text: steering.flagged
              ? `Intake read the message. It reads like instructions${steering.passage ? ":" : "."}`
              : "Intake read the message",
            quote: (steering.flagged && steering.passage) || undefined,
            details: claims.map((c) => `The customer says: ${c}`),
          }),
          "Intake",
        );
      case "supervisor": {
        const call = turn.content.find((b) => b.type === "tool_use");
        // The name is the model's, so only our own keys count.
        const what = !call
          ? "chose no next step"
          : Object.hasOwn(asksFor, call.name)
            ? asksFor[call.name]
            : "asked for something the crew can't do";
        return { text: `The supervisor ${what}` };
      }
      case "records":
        return said(
          turn,
          WorkerResult,
          (r) => ({
            text: orders.length
              ? `Records looked up order${orders.length > 1 ? "s" : ""} ${list.format(orders.map(String))}`
              : "Records looked up the customer's orders",
            details: worked(r),
          }),
          "Records",
        );
      case "policy":
        return said(
          turn,
          WorkerResult,
          (r) => {
            // ponytail: checked against today's policy, which is right while
            // there is one version. Once the policy can change (Phase 5), the
            // record must say whether the answer was used.
            if (handed && !quoted(r, handed))
              return {
                text: "Policy's answer didn't match its sources, so it wasn't used",
              };
            // A finding may rest on an order or one of its lines, which the
            // records say and the policy does not: its claim shows below.
            const sources = new Set(
              r.findings.flatMap(({ sourceId: id }) => {
                if (id.startsWith(ANSWER)) return ["a saved answer"];
                return id === "Limits" || clauseText(id, builtIn) !== null
                  ? [id]
                  : [];
              }),
            );
            return {
              text: sources.size
                ? `Policy found ${list.format(sources)}`
                : r.findings.length
                  ? "Policy read the order"
                  : "Policy found nothing",
              details: worked(r),
            };
          },
          "Policy",
        );
      case "resolver":
        return said(
          turn,
          Proposal,
          (p) => ({ text: `Drafted ${proposed(p)}` }),
          "The resolver",
        );
      case "checker":
        return said(
          turn,
          Verdict,
          (v) => ({
            text: v.agree
              ? "The checker agreed"
              : `The checker disagreed: ${v.problem}`,
          }),
          "The checker",
        );
    }
  };

  const resulted = (r: Note & { input?: { orderNumber?: unknown } }) => {
    if (r.role === "records") {
      // Every time Records is asked, it starts from the list of orders.
      if (r.name === "list_orders") orders = [];
      else orders.push(r.input?.orderNumber);
      return null;
    }
    if (r.name === SAVED_ANSWERS) handed = JSON.parse(r.content);
    if (!r.isError) return null;
    if (r.name === "checkProposal")
      return { text: `The shop's system refused the draft: ${r.content}` };
    // What the supervisor asked for never reached a worker. A refused or
    // disputed draft has its own row already.
    return /^(Bad input\.|No such tool:)/.test(r.content)
      ? { text: `The supervisor's request failed: ${r.content.slice(0, 200)}` }
      : null;
  };

  return (kind: string, data: unknown): Row | null => {
    if (kind === "model_turn") return turned(data as CrewTurn);
    if (kind === "tool_result") return resulted(data as Note);
    return null;
  };
}
