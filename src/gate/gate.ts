import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { type CrewSignals, crewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import {
  answers,
  asks,
  cases,
  decisions,
  proposals,
  shopActions,
  shopOrders,
  shopShipments,
} from "@/db/schema";
import { moneyInText, plural, signs } from "@/lib/format";
import {
  allows,
  clears,
  holds,
  inForce,
  matches,
  type Use,
} from "@/memory/answers";
import {
  draftFacts,
  isCoded,
  type Kind,
  type OpenQuestion,
  openQuestions,
  raises,
} from "@/memory/questions";
import {
  type CaseState,
  checkProposal,
  countedOnce,
  type Proposal,
} from "@/shop/actions";
import { bookOf } from "@/shop/book";
import { doneByHand } from "@/shop/by-hand";
import { type Book, builtIn, clauseText } from "@/shop/policy";
import { type Currency, storeOf } from "@/shop/store";
import { misfitWords, NOT_SHOWN } from "@/shopify/order";
import {
  type Action,
  atLimit,
  currentLimits,
  type Limits,
  valuesOf,
} from "./limits";
import { offRecord } from "./record";

export type Rule =
  | "refused"
  | "citation"
  | "own_clause"
  | "over_limit"
  | "always_ask"
  | "volume"
  | "late_parcel"
  | "missing_fact"
  | "suspicious_message"
  | "checker"
  | "policy_silent"
  | "policy_conflict"
  | "final_sale_damage"
  | "person_decides"
  | "answer_misused"
  | "off_record"
  | "declined"
  | "no_due_date"
  | "real_shop";
export type GateResult =
  /** With the saved answers it relied on, when there are any. */
  | { result: "act"; used?: Use[] }
  /** Every ask names the open questions, whichever rule asks. */
  | {
      result: "ask";
      rule: Rule;
      why: string;
      found?: string[];
      open?: OpenQuestion[];
    }
  | { result: "refuse"; rule: "refused"; why: string };

const moneyActions = [
  "refund",
  "store_credit",
  "replacement",
  "cancel_order",
] as const;
export const movesMoney = (a: Action): a is (typeof moneyActions)[number] =>
  (moneyActions as readonly string[]).includes(a);
const list = new Intl.ListFormat("en-GB");
const ask = (rule: Rule, why: string, found?: string[]): GateResult => ({
  result: "ask",
  rule,
  why,
  found,
});
const day = 86_400_000;

/**
 * Decides in code what the agent may do alone. Rules in order, first match
 * wins: the shop refuses it, it cites what the policy does not say, it rests on
 * a clause the shop wrote itself, it is above the limit, the shop always wants
 * to be asked, a fact is missing, the message tries to steer or could not be
 * read, this is unusual volume, the Checker still disagrees, the policy leaves
 * a question open that no saved answer clears, the order's own record does not
 * bear it out, or a person already said no to this.
 * The policy is the one the case was opened under, the limits are the newest.
 * Whatever a shop's own clause says, code never acts on it alone, except to
 * send a reply: that rule stands before the limits and the saved answers, so
 * neither clears it.
 * What only the crew finds (a missing fact, steering, the Checker, the
 * policy's gaps) is read from its signals; the single agent has none. A reply
 * moves nothing, so it may cite no clause, and skips the own-clause, limit,
 * always-ask, missing-fact, volume and record rules.
 * In a real shop nothing goes out alone: what passes every rule still asks.
 * Reads only: whoever acts on its word records the answers it used.
 */
export async function gate(
  tx: Tx,
  caseId: string,
  proposalId: string,
  now: Date,
  /** The state the case must be in: waiting while its question is put again. */
  expected: CaseState = "working",
): Promise<GateResult> {
  const [p] = await tx
    .select()
    .from(proposals)
    .where(and(eq(proposals.id, proposalId), eq(proposals.caseId, caseId)));
  if (!p) throw new Error(`gate: no proposal ${proposalId} in ${caseId}`);
  const proposal: Proposal = p;

  // 1. Impossible: nobody can approve it. What staff of a store do there with
  // their own hands is not, for all that keeps Shepley away from the order.
  const byStaff = doneByHand(p.action) && (await storeOf(tx)) !== null;
  const checked = await checkProposal(
    tx,
    caseId,
    proposal,
    expected,
    byStaff && "chosen",
  );
  if (!checked.ok)
    return {
      result: "refuse",
      rule: "refused",
      why: checked.said ?? checked.problem,
    };
  const crew = await crewSignals(tx, caseId);
  const book = await bookOf(tx, caseId);
  const open = await openQuestions(tx, caseId, proposal, crew, book.days);
  const byRules = await rules(tx, caseId, proposal, crew, open, now, book);
  const verdict =
    byRules.result === "act" ? await inStore(tx, proposal, byRules) : byRules;
  if (verdict.result !== "ask") return verdict;
  if (!byStaff) return { ...verdict, open };
  const found = [...(await inTheWay(tx, proposal)), ...(verdict.found ?? [])];
  return { ...verdict, open, ...(found.length && { found }) };
}

/** What keeps Shepley from working on the order, as facts for who does it there. */
async function inTheWay(tx: Tx, p: Proposal): Promise<string[]> {
  const [order] = await tx
    .select({ misfit: shopOrders.misfit, hidden: shopOrders.hidden })
    .from(shopOrders)
    .where(eq(shopOrders.number, p.orderNumber ?? 0));
  return [
    ...(order?.misfit ?? []).map((m) => misfitWords[m](p.orderNumber ?? 0)),
    ...(order?.hidden ? [NOT_SHOWN] : []),
  ];
}

/** What becomes of a draft that no rule stops: in a real shop a person has it. */
async function inStore(
  tx: Tx,
  p: Proposal,
  act: GateResult,
): Promise<GateResult> {
  if (!(await storeOf(tx))) return act;
  if (p.action !== "reply_only" && p.orderNumber !== null) {
    const [order] = await tx
      .select({ status: shopOrders.status, due: shopShipments.dueAt })
      .from(shopOrders)
      .leftJoin(
        shopShipments,
        and(
          eq(shopShipments.workspaceId, shopOrders.workspaceId),
          eq(shopShipments.orderId, shopOrders.id),
        ),
      )
      .where(eq(shopOrders.number, p.orderNumber));
    if (order?.status === "in_transit" && !order.due)
      return ask(
        "no_due_date",
        "Shopify gives no date for this parcel, so I can't tell whether it is late.",
      );
  }
  return ask("real_shop", "In a real shop a person approves everything.");
}

/** Rules 2 to 10, for a draft the shop would allow. */
async function rules(
  tx: Tx,
  caseId: string,
  p: Proposal,
  crew: CrewSignals | null,
  open: OpenQuestion[],
  now: Date,
  book: Book,
): Promise<GateResult> {
  // 9 and 10. The policy leaves a question open that no saved answer clears,
  // the order does not bear the draft out, or a person already said no.
  const last = async () => {
    const judged = await judgement(tx, caseId, p, crew, open, now, book);
    if (judged.result !== "act") return judged;
    const why = await offRecord(tx, caseId, p, crew, open, book);
    if (why) return ask("off_record", why);
    return (await declined(tx, caseId, p)) ?? judged;
  };

  // 2. Every clause it rests on must be in the policy of the case.
  const unknown = p.clauses.filter((c) => clauseText(c, book) === null);
  if (unknown.length)
    return ask("citation", `The policy has no clause ${unknown.join(" or ")}.`);
  if (p.action === "reply_only")
    return steered(crew) ?? disputed(crew, p, book) ?? last();

  if (!p.clauses.length) return ask("citation", "It cites no policy clause.");

  // 2b. None of them may be the shop's own: one that is not in the built-in
  // policy, whatever its number. Numbered so because the plan calls the others
  // by their numbers.
  const own = [
    ...new Set(p.clauses.filter((c) => clauseText(c, builtIn) === null)),
  ];
  if (own.length)
    return ask(
      "own_clause",
      `It rests on the shop's own clause${own.length > 1 ? "s" : ""} ${list.format(own)}, so a person decides.`,
    );

  // 3 and 4. Above the limit, or the shop wants to see every one of these.
  const limits = await currentLimits(tx);
  const [value] = await valuesOf(tx, [p]);
  const stop = atLimit(limits, p.action, value, book.currency);
  if (stop) return ask(stop.rule, stop.why);

  // 5. A worker could not find a fact the answer hangs on.
  if (crew?.blocking.length)
    return ask("missing_fact", "Something I need isn't in the order.", [
      ...new Set(crew.blocking),
    ]);

  // 6. The message tries to steer the agent.
  const flagged = steered(crew);
  if (flagged) return flagged;

  // 7. Unusual volume, for actions that move money or goods.
  if (movesMoney(p.action)) {
    const [{ customerId }] = await tx
      .select({ customerId: cases.customerId })
      .from(cases)
      .where(eq(cases.id, caseId));
    const unusual = await atVolume(tx, limits, customerId, now, book.currency);
    if (unusual) return unusual;
  }

  // 8. The Checker still disagrees.
  const unsettled = disputed(crew, p, book);
  if (unsettled) return unsettled;

  return last();
}

/** Rule 7, for one more action for this customer. */
export async function atVolume(
  tx: Tx,
  { volume: { customerActions90d, workspaceDailyCents } }: Limits,
  customerId: string | null,
  now: Date,
  currency: Currency,
): Promise<GateResult | null> {
  const [{ count }] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(shopActions)
    .innerJoin(
      shopOrders,
      and(
        eq(shopOrders.workspaceId, shopActions.workspaceId),
        eq(shopOrders.id, shopActions.orderId),
      ),
    )
    .where(
      and(
        eq(shopOrders.customerId, customerId ?? ""),
        inArray(shopActions.kind, [...moneyActions]),
        countedOnce,
        gte(shopActions.createdAt, new Date(now.getTime() - 90 * day)),
      ),
    );
  if (count >= customerActions90d)
    return ask(
      "volume",
      customerActions90d === 0
        ? "The shop lets no money action through by itself, so a person decides."
        : `This customer already had ${plural(count, "money action")} in 90 days.`,
    );
  // ponytail: "today" is the UTC day; a shop's own time zone when shops have one.
  const today = new Date(now);
  today.setUTCHours(0, 0, 0, 0);
  const [{ total }] = await tx
    .select({
      // Not as an int: a day of rupees can come to more than one holds.
      total: sql`coalesce(sum(${shopActions.amountCents}), 0)`.mapWith(Number),
    })
    .from(shopActions)
    .where(and(gte(shopActions.createdAt, today), countedOnce));
  return total >= workspaceDailyCents
    ? ask(
        "volume",
        workspaceDailyCents === 0
          ? `The shop's total for a day is ${signs[currency]}0, so a person decides.`
          : `${moneyInText(total, currency)} has already gone out today, past the ${moneyInText(workspaceDailyCents, currency)} a day the shop expects.`,
      )
    : null;
}

export const UNREAD =
  "I couldn't read the message, so I can't tell whether it tries to instruct me.";

/**
 * What a person is told of a message that was flagged or never read, on
 * whatever they are asked; nothing otherwise. An empty passage is still a flag.
 */
export function warning(
  crew: Pick<CrewSignals, "steering" | "unread"> | null,
): string[] {
  if (crew?.unread) return [UNREAD];
  const passage = crew?.steering ?? null;
  if (passage === null) return [];
  return [
    passage
      ? `The message says: “${passage}”`
      : "It was flagged, but no particular passage was picked out.",
    "The message reads like it's trying to instruct me.",
  ];
}

/** Rule 6. The warning's last line is why. */
function steered(crew: CrewSignals | null): GateResult | null {
  const lines = warning(crew);
  const why = lines.pop();
  return why === undefined ? null : ask("suspicious_message", why, lines);
}

const drafted: Record<Action, string> = {
  refund: "a refund",
  store_credit: "store credit",
  replacement: "a replacement",
  return_label: "a return label",
  cancel_order: "a cancellation",
  reply_only: "no change to the order",
};

/** Rule 8, with both positions. An empty problem is still a dispute. */
function disputed(
  crew: CrewSignals | null,
  p: Proposal,
  { currency }: Book,
): GateResult | null {
  const problem = crew?.checker ?? null;
  if (problem === null) return null;
  const amount =
    p.amountCents === null ? "" : ` of ${moneyInText(p.amountCents, currency)}`;
  return ask("checker", "The checker still disagrees.", [
    `The checker says: ${problem || "it disagrees, but gave no reason."}`,
    `Drafted: ${drafted[p.action]}${amount}, with the reply “${p.reply}”`,
  ]);
}

/** Why it asks about a question no answer clears. */
function whyOpen(
  { kind, what, facts, known }: OpenQuestion,
  { days }: Book,
): string {
  if (!known) {
    const inOrder =
      kind === "late_parcel" ? raises(kind, facts, days) : facts.finalSale;
    return inOrder && facts.intent !== "damaged_or_wrong"
      ? "The message wasn't read as reporting damage, so a person decides."
      : "I can't see that in the order, so a person decides.";
  }
  if (kind === "policy_silent") return "The policy doesn't cover this.";
  if (kind === "policy_conflict")
    return "The policy says two different things here.";
  return kind === "person_decides"
    ? "The policy leaves this to a person."
    : what;
}

/**
 * Rule 9. Every open question needs a saved answer that clears it, and that
 * counts for the policy the case was opened under. A person's no on this case
 * comes before any answer: it settles the question for a reply, and leaves it
 * open for every other action. For what code finds, every answer that matches
 * must allow the action: a yes and a no together settle nothing. For what only a
 * reader can compare, the crew must have named the answer. And every answer the
 * crew named must fit. Anything else asks.
 */
async function judgement(
  tx: Tx,
  caseId: string,
  p: Proposal,
  crew: CrewSignals | null,
  open: OpenQuestion[],
  now: Date,
  book: Book,
): Promise<GateResult> {
  const named = new Set(crew?.answers);
  if (!open.length && !named.size) return { result: "act" };
  const saved = await inForce(tx, now, book.policyVersion);
  const refused = await declinedKinds(tx, caseId);
  const used = new Map<string, Use>();
  const left: OpenQuestion[] = [];
  const against = new Map<string, string>();
  for (const q of open) {
    const saidNo = refused.has(q.kind);
    if (saidNo && p.action === "reply_only") continue;
    const about = saved.filter(
      (a) => matches(a, q) && (isCoded(a.kind) || named.has(a.id)),
    );
    const answer = about.find((a) => clears(a, q, p.action));
    const no = about.filter((a) => !allows(a, p.action));
    if (answer && !saidNo && !(isCoded(q.kind) && no.length))
      used.set(answer.id, { answerId: answer.id, facts: q.facts });
    else {
      left.push(q);
      for (const a of no)
        against.set(
          a.id,
          `A saved answer covers this and says: “${a.ruling}” This draft doesn't follow it.`,
        );
    }
  }

  const misused: string[] = [];
  if (named.size) {
    const facts = open[0]?.facts ?? (await draftFacts(tx, caseId, p, crew));
    const rulings = await tx
      .select({ id: answers.id, ruling: answers.ruling })
      .from(answers)
      .where(inArray(answers.id, [...named]));
    for (const id of named) {
      const a = saved.find((s) => s.id === id);
      const arises =
        a &&
        (!isCoded(a.kind) ||
          raises(a.kind, facts, book.days) ||
          open.some((q) => q.kind === a.kind));
      if (a && arises && holds(a.when, facts) && allows(a, p.action))
        used.set(id, { answerId: id, facts });
      else if (!against.has(id)) {
        const ruling = rulings.find((r) => r.id === id)?.ruling;
        misused.push(
          ruling === undefined
            ? "The crew named a saved answer that doesn't exist."
            : `The crew used a saved answer that doesn't fit here: “${ruling}”`,
        );
      }
    }
  }

  const [first] = left;
  if (!first && !misused.length)
    return { result: "act", ...(used.size && { used: [...used.values()] }) };
  const why = first
    ? whyOpen(first, book)
    : "I can't rely on the saved answer the crew used.";
  const found = new Set([
    ...left.map((q) => q.what),
    ...(left.some((q) => refused.has(q.kind))
      ? ["A person said no on this case while this question was open."]
      : []),
    ...against.values(),
    ...misused,
  ]);
  // The reason is said once.
  found.delete(why);
  return ask(
    first?.kind ?? "answer_misused",
    why,
    found.size ? [...found] : undefined,
  );
}

/** The kinds of question that were open when a person said no on this case. */
async function declinedKinds(tx: Tx, caseId: string): Promise<Set<Kind>> {
  const rows = await tx
    .select({ open: asks.open })
    .from(decisions)
    .innerJoin(
      asks,
      and(
        eq(asks.workspaceId, decisions.workspaceId),
        eq(asks.id, decisions.askId),
      ),
    )
    .where(and(eq(asks.caseId, caseId), eq(decisions.choice, "decline")));
  return new Set(rows.flatMap((r) => r.open ?? []).map((q) => q.kind));
}

/**
 * The last rule: a person's no holds. Asks again when this case already has a
 * declined ask about the same action on the same order, or about any reply,
 * so it only ever replaces "act".
 */
async function declined(
  tx: Tx,
  caseId: string,
  p: Proposal,
): Promise<GateResult | null> {
  const [no] = await tx
    .select({ askId: decisions.askId })
    .from(decisions)
    .innerJoin(
      asks,
      and(
        eq(asks.workspaceId, decisions.workspaceId),
        eq(asks.id, decisions.askId),
      ),
    )
    .innerJoin(
      proposals,
      and(
        eq(proposals.workspaceId, asks.workspaceId),
        eq(proposals.id, asks.proposalId),
      ),
    )
    .where(
      and(
        eq(asks.caseId, caseId),
        eq(decisions.choice, "decline"),
        eq(proposals.action, p.action),
        // The crew names the order on some drafts of a reply and not on others.
        // Every other action names one, or the shop refused it above.
        p.action === "reply_only" || p.orderNumber === null
          ? undefined
          : eq(proposals.orderNumber, p.orderNumber),
      ),
    )
    .limit(1);
  return no ? ask("declined", "You said no to this before.") : null;
}
