import { desc } from "drizzle-orm";
import { z } from "zod";
import { IntakeForm } from "@/crew/forms";
import type { Tx } from "@/db/client";
import { answers } from "@/db/schema";
import type { Action } from "@/gate/limits";
import { currentPolicy } from "@/shop/policy";
import type { Kind, QuestionFacts } from "./questions";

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

export type Standing =
  | "active"
  | "retired"
  | "wrong"
  | "policy_changed"
  | "review_due";

/** Whether it applies, and if not, the first reason why. */
export function standing(a: Answer, now: Date): Standing {
  if (a.retiredAt) return "retired";
  if (a.wrongAt) return "wrong";
  if (a.policyVersion !== currentPolicy) return "policy_changed";
  if (a.reviewOn <= now) return "review_due";
  return "active";
}

/** The answers that apply now, newest first. */
export async function inForce(tx: Tx, now: Date): Promise<Answer[]> {
  // ponytail: filtered in code; in SQL once a workspace has thousands of answers.
  const all = await tx.select().from(answers).orderBy(desc(answers.createdAt));
  return all.filter((a) => standing(a, now) === "active");
}
