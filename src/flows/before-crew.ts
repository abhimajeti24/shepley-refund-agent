import { and, asc, eq, isNotNull } from "drizzle-orm";
import { RetryableError } from "workflow";
import { wasUndone } from "@/agent/cases";
import { factsAllowed } from "@/asks/asks";
import { inWords, type Question } from "@/asks/question";
import { withWorkspace } from "@/db/client";
import { cases, executions, misfits, proposals, shopOrders } from "@/db/schema";
import { doneByHand } from "@/shop/by-hand";
import { siteStopped } from "@/shop/site-stop";
import { storeOf } from "@/shop/store";
import { RECENT, tryCopy } from "@/shopify/copy";
import { misfitWords } from "@/shopify/order";
import { cannotSee, orders, unseen } from "@/shopify/seen";

const yours = (
  rule: string,
  question: string,
  found: string[] = [],
): Question => ({ proposalId: null, rule, question, found, wouldDo: "" });

/**
 * What goes to a person when the orders could not be copied, or null when they
 * were. Throws when trying again may help, so that the step does, until its last
 * try.
 */
function notCopied(
  copied: Awaited<ReturnType<typeof tryCopy>>,
  lastTry: boolean,
): Question | null {
  if (copied === "gone")
    return yours(
      "store_gone",
      "Shopify no longer lets me in, so this one is yours.",
    );
  if (copied !== "down") return null;
  if (!lastTry)
    // Why is in the log already. The run stores this one, so it holds nothing.
    throw new RetryableError("The orders could not be copied", {
      retryAfter: "30s",
    });
  return yours(
    "shopify_down",
    "I couldn't copy the orders from Shopify, so this one is yours.",
  );
}

/**
 * Copies a store's orders and says what goes to a person before any model is
 * asked, or null when the crew may work. A sample shop costs one query and gives
 * null. Throws as `notCopied` does.
 */
export async function beforeCrew(
  workspaceId: string,
  caseId: string,
  lastTry: boolean,
): Promise<Question | null> {
  const copied = await tryCopy(workspaceId, caseId);
  if (copied === "sample") return null;
  const away = notCopied(copied, lastTry);
  if (away) return away;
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

/**
 * Copies a store's orders right before what a person approved on this ask goes
 * out: an admin can have stopped all runs for days. A reply may rest on a copy
 * that is recent, money may not. The executor then compares. Gives what goes to
 * a person instead, with the draft kept for them to approve later. "stopped"
 * while the site is: then Shopify is not asked, and nothing may go out on that.
 * Throws as `notCopied` does.
 */
export async function beforeSending(
  workspaceId: string,
  proposalId: string,
  askId: string,
  lastTry: boolean,
): Promise<Question | "stopped" | null> {
  const held = await withWorkspace(workspaceId, async (tx) => {
    const store = await storeOf(tx);
    if (!store) return null;
    const [found] = await tx
      .select({
        proposal: proposals,
        state: executions.state,
        sentAt: executions.sentAt,
      })
      .from(proposals)
      .leftJoin(
        executions,
        and(
          eq(executions.workspaceId, proposals.workspaceId),
          eq(executions.proposalId, proposals.id),
        ),
      )
      .where(eq(proposals.id, proposalId));
    // Once sent it may have gone out, and then the executor alone says how it
    // ended. A run can also have died after its claim, before it sent anything,
    // and what was held back can be approved again: both need a copy.
    if (
      !found ||
      found.sentAt ||
      ["done", "in_doubt"].includes(found.state ?? "")
    )
      return null;
    const { proposal } = found;
    // Staff did it in Shopify already, whatever Shopify shows or says now.
    if (doneByHand(proposal.action)) return null;
    // Nothing goes out then, and the executor says why.
    if (await wasUndone(tx, proposal.caseId, askId)) return null;
    if (await siteStopped(tx)) return "stopped";
    // Without an order there is nothing to compare, and a reply that a person
    // wrote rests on their own word. Neither keeps any facts.
    const isReply = proposal.action === "reply_only";
    if (isReply && !(await factsAllowed(tx, proposal.caseId, askId, null)))
      return null;
    return {
      caseId: proposal.caseId,
      wouldDo: inWords(proposal, store),
      maxAge: isReply ? RECENT : 0,
    };
  });
  if (!held || held === "stopped") return held;
  const { caseId, wouldDo, maxAge } = held;
  const away = notCopied(await tryCopy(workspaceId, caseId, maxAge), lastTry);
  if (!away) return null;
  // Shopify can take a while, and the yes can be taken back in the meantime.
  const undone = await withWorkspace(workspaceId, (tx) =>
    wasUndone(tx, caseId, askId),
  );
  return undone ? null : { ...away, proposalId, wouldDo };
}
