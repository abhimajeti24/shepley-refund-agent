import { and, asc, eq, isNotNull } from "drizzle-orm";
import { RetryableError } from "workflow";
import type { Question } from "@/asks/question";
import { withWorkspace } from "@/db/client";
import { cases, misfits, shopOrders } from "@/db/schema";
import { tryCopy } from "@/shopify/copy";
import { misfitWords } from "@/shopify/order";
import { cannotSee, orders, unseen } from "@/shopify/seen";

const yours = (
  rule: string,
  question: string,
  found: string[] = [],
): Question => ({ proposalId: null, rule, question, found, wouldDo: "" });

/**
 * Copies a store's orders and says what goes to a person before any model is
 * asked, or null when the crew may work. A sample shop costs one query and gives
 * null. Throws when Shopify does not answer, so that the step tries again, until
 * its last try.
 */
export async function beforeCrew(
  workspaceId: string,
  caseId: string,
  lastTry: boolean,
): Promise<Question | null> {
  const copied = await tryCopy(workspaceId, caseId);
  if (copied === "sample") return null;
  if (copied === "gone")
    return yours(
      "store_gone",
      "Shopify no longer lets me in, so this one is yours.",
    );
  if (copied === "down") {
    if (!lastTry)
      // Why is in the log already. The run stores this one, so it holds nothing.
      throw new RetryableError("The orders could not be copied", {
        retryAfter: "30s",
      });
    return yours(
      "shopify_down",
      "Shopify didn't answer, so this one is yours.",
    );
  }
  return withWorkspace(workspaceId, async (tx) => {
    // Any of them: the crew sees all of its customer's orders, whichever the
    // ticket is about.
    const odd = await tx
      .select({ number: shopOrders.number, misfit: shopOrders.misfit })
      .from(cases)
      .innerJoin(
        shopOrders,
        and(
          eq(shopOrders.workspaceId, cases.workspaceId),
          eq(shopOrders.customerId, cases.customerId),
          eq(shopOrders.hidden, false),
          isNotNull(shopOrders.misfit),
        ),
      )
      .where(eq(cases.id, caseId))
      .orderBy(asc(shopOrders.number));
    if (odd.length) {
      const reasons = new Set(odd.flatMap((o) => o.misfit ?? []));
      await tx
        .insert(misfits)
        .values([...reasons].map((reason) => ({ workspaceId, caseId, reason })))
        .onConflictDoNothing();
      return yours(
        "does_not_fit",
        `I can't work on ${orders(odd.map((o) => o.number))}, so this one is yours.`,
        odd.flatMap((o) =>
          (o.misfit ?? []).map((reason) => misfitWords[reason](o.number)),
        ),
      );
    }
    const missing = await unseen(tx, caseId);
    return missing.length ? yours("unseen_order", cannotSee(missing)) : null;
  });
}
