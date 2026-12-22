import { and, eq, gte, inArray, sql } from "drizzle-orm";
import { type CrewSignals, crewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import {
  asks,
  cases,
  decisions,
  proposals,
  shopActions,
  shopOrderLines,
  shopOrders,
  shopShipments,
} from "@/db/schema";
import { type CaseState, checkProposal, type Proposal } from "@/shop/actions";
import { policyText } from "@/shop/policy";
import { type Action, currentLimits } from "./limits";

export type Rule =
  | "refused"
  | "citation"
  | "over_limit"
  | "always_ask"
  | "volume"
  | "late_parcel"
  | "missing_fact"
  | "suspicious_message"
  | "checker"
  | "policy_silent"
  | "policy_conflict"
  | "declined";
export type GateResult =
  | { result: "act" }
  | { result: "ask"; rule: Rule; why: string; found?: string[] }
  | { result: "refuse"; rule: "refused"; why: string };

/** Every clause number in the policy, like "4.1". */
const clauses = new Set(policyText.match(/^\d+\.\d+(?= )/gm));
const moneyActions = [
  "refund",
  "store_credit",
  "replacement",
  "cancel_order",
] as const;
const movesMoney = (a: Action): a is (typeof moneyActions)[number] =>
  (moneyActions as readonly string[]).includes(a);
const words: Record<Action, string> = {
  refund: "refunds",
  store_credit: "store credit",
  replacement: "replacements",
  return_label: "return labels",
  cancel_order: "cancellations",
  reply_only: "replies",
};
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
const ask = (rule: Rule, why: string, found?: string[]): GateResult => ({
  result: "ask",
  rule,
  why,
  found,
});
const day = 86_400_000;

/**
 * Decides in code what the agent may do alone. Rules in order, first match
 * wins: the shop refuses it, it cites what the policy does not say, it is above
 * the limit, the shop always wants to be asked, a fact is missing, the message
 * tries to steer or could not be read, this is unusual volume, the Checker
 * still disagrees, the policy is silent, or a person already said no to this.
 * What only the crew finds (a missing fact, steering, the Checker, the
 * policy's gaps) is read from its signals; the single agent has none. A reply
 * moves nothing, so it skips the citation, limit, always-ask, missing-fact,
 * volume and late-parcel rules.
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

  // 1. Impossible: nobody can approve it.
  const checked = await checkProposal(tx, caseId, proposal, expected);
  if (!checked.ok)
    return { result: "refuse", rule: "refused", why: checked.problem };
  const crew = await crewSignals(tx, caseId);
  if (p.action === "reply_only")
    return (
      steered(crew) ??
      disputed(crew, proposal) ??
      gap(crew) ??
      declined(tx, caseId, proposal)
    );

  // 2. Every clause it rests on must be in the policy.
  const unknown = p.clauses.filter((c) => !clauses.has(c));
  if (!p.clauses.length) return ask("citation", "It cites no policy clause.");
  if (unknown.length)
    return ask("citation", `The policy has no clause ${unknown.join(" or ")}.`);

  // 3. Above the limit. A replacement counts what was paid for the items.
  const limits = await currentLimits(tx);
  const { maxCents, alwaysAsk } = limits[p.action];
  const value =
    p.action === "replacement"
      ? await paidFor(tx, p.lines)
      : (p.amountCents ?? 0);
  if (maxCents !== null && value > maxCents)
    return ask(
      "over_limit",
      `${dollars(value)} is above the ${dollars(maxCents)} limit for ${words[p.action]}.`,
    );

  // 4. The shop wants to see every one of these.
  if (alwaysAsk)
    return ask("always_ask", `The shop asks to see all ${words[p.action]}.`);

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
    const { customerActions90d, workspaceDailyCents } = limits.volume;
    const [{ customerId }] = await tx
      .select({ customerId: cases.customerId })
      .from(cases)
      .where(eq(cases.id, caseId));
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
          gte(shopActions.createdAt, new Date(now.getTime() - 90 * day)),
        ),
      );
    if (count >= customerActions90d)
      return ask(
        "volume",
        `This customer already had ${count} money actions in 90 days.`,
      );
    // ponytail: "today" is the UTC day; a shop's own time zone when shops have one.
    const today = new Date(now);
    today.setUTCHours(0, 0, 0, 0);
    const [{ total }] = await tx
      .select({
        total: sql<number>`coalesce(sum(${shopActions.amountCents}), 0)::int`,
      })
      .from(shopActions)
      .where(gte(shopActions.createdAt, today));
    if (total >= workspaceDailyCents)
      return ask(
        "volume",
        `${dollars(total)} has already gone out today, past the ${dollars(workspaceDailyCents)} a day the shop expects.`,
      );
  }

  // 8. The Checker still disagrees.
  const unsettled = disputed(crew, proposal);
  if (unsettled) return unsettled;

  // 9. Where the policy is silent. 4.2 counts 30 days from ordering and says
  // nothing of a courier who was late, so a person decides.
  const late = await lateParcel(tx, caseId, proposal);
  if (late) return ask("late_parcel", late);
  return gap(crew) ?? declined(tx, caseId, proposal);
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
function disputed(crew: CrewSignals | null, p: Proposal): GateResult | null {
  const problem = crew?.checker ?? null;
  if (problem === null) return null;
  const amount = p.amountCents === null ? "" : ` of ${dollars(p.amountCents)}`;
  return ask("checker", "The checker still disagrees.", [
    `The checker says: ${problem || "it disagrees, but gave no reason."}`,
    `Drafted: ${drafted[p.action]}${amount}, with the reply “${p.reply}”`,
  ]);
}

/** Rule 9, for what Policy found silent or in conflict. */
function gap(crew: CrewSignals | null): GateResult | null {
  if (!crew?.policyGap) return null;
  const { rule, what } = crew.policyGap;
  const why =
    rule === "policy_silent"
      ? "The policy doesn't cover this."
      : "The policy says two different things here.";
  return ask(rule, why, [what]);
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
): Promise<GateResult> {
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
  return no
    ? ask("declined", "You said no to this before.")
    : { result: "act" };
}

/**
 * Damage reported after 4.2's 30 days that would be inside them had the
 * parcel come on time. Days count from the day the customer wrote.
 */
async function lateParcel(
  tx: Tx,
  caseId: string,
  p: Proposal,
): Promise<string | null> {
  if (p.action !== "refund" && p.action !== "replacement") return null;
  if (!p.clauses.includes("4.1") || p.orderNumber === null) return null;
  const [row] = await tx
    .select({
      reported: cases.createdAt,
      ordered: shopOrders.orderedAt,
      due: shopShipments.dueAt,
      delivered: shopShipments.deliveredAt,
    })
    .from(cases)
    .innerJoin(
      shopOrders,
      and(
        eq(shopOrders.customerId, cases.customerId),
        eq(shopOrders.number, p.orderNumber),
      ),
    )
    .innerJoin(shopShipments, eq(shopShipments.orderId, shopOrders.id))
    .where(eq(cases.id, caseId));
  if (!row?.delivered) return null;
  const days = daysBetween(row.ordered, row.reported);
  const late = daysBetween(row.due, row.delivered);
  if (days <= 30 || late <= 0 || days - late > 30) return null;
  return `Damage must be reported within 30 days of ordering. This is day ${days}, but the courier was ${late} days late.`;
}

/** Whole calendar days from a to b, in UTC. */
const daysBetween = (a: Date, b: Date) =>
  Math.round(
    (Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) -
      Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())) /
      day,
  );

/** What the customer paid for these lines. */
async function paidFor(tx: Tx, lines: Proposal["lines"]): Promise<number> {
  const rows = await tx
    .select({ id: shopOrderLines.id, unitCents: shopOrderLines.unitCents })
    .from(shopOrderLines)
    .where(
      inArray(
        shopOrderLines.id,
        lines.map((l) => l.lineId),
      ),
    );
  return lines.reduce(
    (sum, l) =>
      sum + (rows.find((r) => r.id === l.lineId)?.unitCents ?? 0) * l.quantity,
    0,
  );
}
