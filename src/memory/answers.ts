import { asc, desc, sql } from "drizzle-orm";
import { z } from "zod";
import { IntakeForm } from "@/crew/forms";
import type { Tx } from "@/db/client";
import { answers, answerUses } from "@/db/schema";
import type { Action } from "@/gate/limits";
import { plural } from "@/lib/format";
import { daysOf } from "@/shop/book";
import type { Book } from "@/shop/policy";
import {
  factsFor,
  isCoded,
  type Kind,
  type OpenQuestion,
  type QuestionFacts,
  raises,
} from "./questions";

const days = (min: number) => z.int().min(min).max(365).nullable();

/** The conditions a saved answer holds under: every one that is set must hold. */
export const When = z.object({
  daysSinceDeliveryAtMost: days(0),
  daysSinceOrderAtMost: days(0),
  daysLateAtLeast: days(1),
  category: z.string().nullable(),
  orderStatus: z
    .enum(["processing", "in_transit", "delivered", "cancelled"])
    .nullable(),
  intent: IntakeForm.shape.intent.nullable(),
});
export type When = z.infer<typeof When>;
export type Answer = typeof answers.$inferSelect;

/** Money or goods move on a saved answer only for a question code can find. */
export const mayAllow: Record<Kind, Action[]> = {
  late_parcel: ["refund", "replacement", "reply_only"],
  final_sale_damage: ["refund", "replacement", "reply_only"],
  policy_silent: ["reply_only"],
  policy_conflict: ["reply_only"],
  person_decides: [],
};

export function holds(when: When, f: QuestionFacts): boolean {
  const atMost = (limit: number | null, fact: number | null) =>
    limit === null || (fact !== null && fact <= limit);
  return (
    atMost(when.daysSinceDeliveryAtMost, f.daysSinceDelivery) &&
    atMost(when.daysSinceOrderAtMost, f.daysSinceOrder) &&
    (when.daysLateAtLeast === null ||
      (f.daysLate !== null && f.daysLate >= when.daysLateAtLeast)) &&
    (when.category === null ||
      (f.categories.length === 1 && f.categories[0] === when.category)) &&
    (when.orderStatus === null || f.orderStatus === when.orderStatus) &&
    (when.intent === null || f.intent === when.intent)
  );
}

/** Whether it is an answer to this question, whatever it says. */
export const matches = (
  a: Pick<Answer, "kind" | "when">,
  q: OpenQuestion,
): boolean => q.known && a.kind === q.kind && holds(a.when, q.facts);

/** A stored answer never allows more than its kind may, whatever it lists. */
export const allows = (a: Answer, action: Action): boolean =>
  a.actions.includes(action) && mayAllow[a.kind].includes(action);

/** Whether this answer settles the question for a draft of this action. */
export const clears = (a: Answer, q: OpenQuestion, action: Action): boolean =>
  matches(a, q) && allows(a, action);

/**
 * Whether one case could meet both. The day limits and what each allows are
 * ignored, so a yes and a no for the same cases collide.
 */
export function overlaps(
  a: Pick<Answer, "kind" | "when">,
  b: Pick<Answer, "kind" | "when">,
): boolean {
  return (
    a.kind === b.kind &&
    (["category", "orderStatus", "intent"] as const).every(
      (key) =>
        a.when[key] === null ||
        b.when[key] === null ||
        a.when[key] === b.when[key],
    )
  );
}

export const REVIEW_DAYS = 180;

/** Why an answer does not apply, in the order a person is told. */
export const stopReasons = [
  "retired",
  "wrong",
  "policy_changed",
  "review_due",
] as const;
export type Stop = (typeof stopReasons)[number];

/** The versions of the policy an answer was given under and confirmed for. */
export type Versions = Pick<Answer, "policyVersion" | "earlierVersions">;
export const versionsOf = (a: Versions): number[] => [
  ...a.earlierVersions,
  a.policyVersion,
];
export const countsFor = (a: Versions, version: number): boolean =>
  versionsOf(a).includes(version);

/** Every reason it does not apply under this version of the policy. None: it does. */
export function stops(a: Answer, now: Date, version: number): Stop[] {
  const why: Record<Stop, boolean> = {
    retired: a.retiredAt !== null,
    wrong: a.wrongAt !== null,
    policy_changed: !countsFor(a, version),
    review_due: a.reviewOn <= now,
  };
  return stopReasons.filter((reason) => why[reason]);
}

/** Whether it applies, and if not, the first reason why. */
export const standing = (...about: Parameters<typeof stops>): Stop | "active" =>
  stops(...about)[0] ?? "active";

/** Every saved answer, newest first. */
export const allAnswers = (tx: Tx): Promise<Answer[]> =>
  // ponytail: filtered in code; in SQL once a workspace has thousands of answers.
  tx.select().from(answers).orderBy(desc(answers.createdAt), asc(answers.id));

/** The answers that apply now to a case under this version, newest first. */
export async function inForce(
  tx: Tx,
  now: Date,
  version: number,
): Promise<Answer[]> {
  const all = await allAnswers(tx);
  return all.filter((a) => !stops(a, now, version).length);
}

/**
 * What to say of an answer about a late parcel when the newest version gives
 * other days to report damage. Its words and its condition are about the old
 * ones, so it is neither confirmed nor edited. Null for every other answer.
 */
export async function otherDays(
  tx: Tx,
  a: Pick<Answer, "kind" | "retiredAt" | "policyVersion">,
  newest: number,
): Promise<string | null> {
  if (a.kind !== "late_parcel" || a.retiredAt || a.policyVersion === newest)
    return null;
  const { reportDays: about } = await daysOf(tx, a.policyVersion);
  const { reportDays: says } = await daysOf(tx, newest);
  return about === says
    ? null
    : `This answer is about ${plural(about, "day")}, and your policy now says ${says}. Shepley will ask again at the next such case.`;
}

/** What the crew is shown of an answer. */
export type Shown = Pick<Answer, "id" | "question" | "ruling">;

/**
 * At most 20 in force under the policy of the case that hold for one of these
 * orders and, for the code kinds, whose question it raises.
 */
export async function candidates(
  tx: Tx,
  caseId: string,
  orderNumbers: number[],
  intent: QuestionFacts["intent"],
  now: Date,
  book: Book,
): Promise<Shown[]> {
  const orders: QuestionFacts[] = [];
  for (const number of orderNumbers)
    orders.push(await factsFor(tx, caseId, number, [], intent));
  return (await inForce(tx, now, book.policyVersion))
    .filter(({ kind, when }) =>
      orders.some(
        (f) => (!isCoded(kind) || raises(kind, f, book.days)) && holds(when, f),
      ),
    )
    .slice(0, 20)
    .map(({ id, question, ruling }) => ({ id, question, ruling }));
}

/** An answer a draft acted on, and the facts it held for. */
export type Use = { answerId: string; facts: QuestionFacts };

/** Once per draft and answer, however often the step that acts is retried. */
export async function recordUses(
  tx: Tx,
  caseId: string,
  proposalId: string,
  used: Use[],
): Promise<void> {
  if (!used.length) return;
  const workspaceId = sql`current_setting('app.workspace_id', true)`;
  await tx
    .insert(answerUses)
    .values(used.map((u) => ({ workspaceId, caseId, proposalId, ...u })))
    .onConflictDoNothing();
}
