import { and, eq, inArray } from "drizzle-orm";
import type { IntakeForm } from "@/crew/forms";
import type { CrewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import {
  cases,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";
import { plural } from "@/lib/format";
import type { Proposal } from "@/shop/actions";
import type { Days } from "@/shop/policy";
import { parseOrderNumber } from "@/shop/queries";

export const kinds = [
  "late_parcel",
  "final_sale_damage",
  "policy_silent",
  "policy_conflict",
  "person_decides",
] as const;
export type Kind = (typeof kinds)[number];
/** The kinds code finds in the order itself. */
export type Coded = "late_parcel" | "final_sale_damage";
export const isCoded = (kind: Kind): kind is Coded =>
  kind === "late_parcel" || kind === "final_sale_damage";

/** What a condition is checked against. A null is a fact nobody has. */
export type QuestionFacts = {
  daysSinceOrder: number | null;
  daysSinceDelivery: number | null;
  /** Delivered minus due; 0 or less is on time; null until delivered. */
  daysLate: number | null;
  /** Any line in question is final sale. */
  finalSale: boolean;
  /** Of the lines in question, each once. */
  categories: string[];
  orderStatus: string | null;
  intent: IntakeForm["intent"] | null;
};

/**
 * known is false when nothing may clear it: the crew reports a kind that code
 * can check and code does not find it, or a refund or replacement is for
 * damage that Intake did not read in the message.
 */
export type OpenQuestion = {
  kind: Kind;
  what: string;
  facts: QuestionFacts;
  known: boolean;
};

const DAY = 86_400_000;
/** Whole calendar days from a to b, in UTC. */
export const daysBetween = (a: Date, b: Date) =>
  Math.round(
    (Date.UTC(b.getUTCFullYear(), b.getUTCMonth(), b.getUTCDate()) -
      Date.UTC(a.getUTCFullYear(), a.getUTCMonth(), a.getUTCDate())) /
      DAY,
  );

/**
 * The facts of these lines of one of the customer's own orders, or of all its
 * lines when none are given. Days count to the day the customer wrote.
 */
export async function factsFor(
  tx: Tx,
  caseId: string,
  orderNumber: number | null,
  lineIds: string[],
  intent: QuestionFacts["intent"],
): Promise<QuestionFacts> {
  const number = parseOrderNumber(String(orderNumber));
  // ponytail: one shipment an order; all of them once a shop sends one in parts.
  const [order] = number
    ? await tx
        .select({
          id: shopOrders.id,
          status: shopOrders.status,
          ordered: shopOrders.orderedAt,
          reported: cases.createdAt,
          due: shopShipments.dueAt,
          delivered: shopShipments.deliveredAt,
        })
        .from(cases)
        .innerJoin(
          shopOrders,
          and(
            eq(shopOrders.customerId, cases.customerId),
            eq(shopOrders.number, number),
          ),
        )
        .leftJoin(shopShipments, eq(shopShipments.orderId, shopOrders.id))
        .where(eq(cases.id, caseId))
    : [];
  if (!order)
    return {
      daysSinceOrder: null,
      daysSinceDelivery: null,
      daysLate: null,
      finalSale: false,
      categories: [],
      orderStatus: null,
      intent,
    };
  const items = await tx
    .select({
      category: shopProducts.category,
      finalSale: shopProducts.finalSale,
    })
    .from(shopOrderLines)
    .innerJoin(shopProducts, eq(shopProducts.id, shopOrderLines.productId))
    .where(
      and(
        eq(shopOrderLines.orderId, order.id),
        lineIds.length ? inArray(shopOrderLines.id, lineIds) : undefined,
      ),
    );
  const { ordered, reported, due, delivered } = order;
  const since = delivered && daysBetween(delivered, reported);
  return {
    daysSinceOrder: daysBetween(ordered, reported),
    // Below 0 it had not come when the customer wrote.
    daysSinceDelivery: since !== null && since >= 0 ? since : null,
    daysLate: due && delivered && daysBetween(due, delivered),
    finalSale: items.some((i) => i.finalSale),
    categories: [...new Set(items.map((i) => i.category))],
    orderStatus: order.status,
    intent,
  };
}

/** The order a draft is about. A reply may leave it to the form. */
export function draftOrder(
  p: Pick<Proposal, "action" | "orderNumber">,
  crew: CrewSignals | null,
): number | null {
  const [named = null, ...others] = new Set(crew?.form?.orderNumbers);
  const fromForm = p.action === "reply_only" && !others.length ? named : null;
  return p.orderNumber ?? fromForm;
}

/** What a draft's conditions are checked against. */
export function draftFacts(
  tx: Tx,
  caseId: string,
  p: Proposal,
  crew: CrewSignals | null,
): Promise<QuestionFacts> {
  return factsFor(
    tx,
    caseId,
    draftOrder(p, crew),
    p.lines.map((l) => l.lineId),
    crew?.form?.intent ?? null,
  );
}

/**
 * Whether the order itself raises the question. A late parcel does when the
 * days 4.2 gives have passed but would not have, had it come on time: the policy
 * says nothing of a courier who was late.
 */
export function raises(
  kind: Coded,
  f: QuestionFacts,
  { reportDays }: Days,
): boolean {
  if (kind === "final_sale_damage")
    return f.finalSale && f.intent === "damaged_or_wrong";
  const { daysSinceOrder: age, daysLate: late } = f;
  return (
    age !== null &&
    late !== null &&
    age > reportDays &&
    late > 0 &&
    age - late <= reportDays
  );
}

/**
 * The judgement questions a draft leaves open, each kind once: what code finds
 * in the order, the message's intent and the clauses it cites, then what the
 * crew reported.
 */
export async function openQuestions(
  tx: Tx,
  caseId: string,
  p: Proposal,
  crew: CrewSignals | null,
  days: Days,
): Promise<OpenQuestion[]> {
  const facts = await draftFacts(tx, caseId, p, crew);
  const open = new Map<Kind, OpenQuestion>();
  const add = (kind: Kind, what: string, known: boolean) => {
    if (!open.has(kind)) open.set(kind, { kind, what, facts, known });
  };
  const reported = facts.intent === "damaged_or_wrong";
  const cites = (clause: string) => p.clauses.includes(clause);
  // A draft about reported damage can name the wrong clause, or none.
  const settles =
    (p.action === "refund" || p.action === "replacement") &&
    (cites("4.1") || reported);
  const refuses = (clause: string) =>
    p.action === "reply_only" &&
    (cites(clause) || (reported && !p.clauses.length));

  if ((settles || refuses("4.2")) && raises("late_parcel", facts, days))
    add(
      "late_parcel",
      `Damage must be reported within ${plural(days.reportDays, "day")} of ordering. This is day ${facts.daysSinceOrder}, but the courier was ${plural(facts.daysLate ?? 0, "day")} late.`,
      !settles || reported,
    );
  if (
    (settles && facts.finalSale) ||
    (refuses("3.1") && raises("final_sale_damage", facts, days))
  )
    add(
      "final_sale_damage",
      reported
        ? "This final-sale item came damaged or wrong. Clause 3.1 says no refund, and clause 4.1 says refund or replace it."
        : "This is a final-sale item. Clause 3.1 says no refund, and clause 4.1 says refund or replace it only if it came damaged or wrong.",
      reported,
    );
  if (cites("5.3") || cites("7.2"))
    add("person_decides", "The policy leaves this to a person.", true);
  // What code could have found and did not, no answer may clear.
  for (const { kind, what } of crew?.open ?? [])
    add(kind, what, !isCoded(kind));
  return [...open.values()];
}
