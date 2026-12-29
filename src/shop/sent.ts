import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  cases,
  executions,
  proposals,
  shopActions,
  shopOrders,
  stores,
} from "@/db/schema";
import { logKind } from "@/lib/log";
import { asking } from "@/shopify/access";
import { look, type Refunded } from "@/shopify/act";
import { ShopifyDenied, ShopifyGone } from "@/shopify/calls";
import type { StoredProposal } from "./actions";

// What a store sent to Shopify is the one chance of its case. Whoever sends, asks
// or decides something about a case looks here first.

export type State = (typeof executions.$inferSelect)["state"];

/**
 * Shopify knows a key for 24 hours. After that the same request acts again. A
 * cancellation has none, and is not sent again after so long either.
 */
export const KEY_LASTS = 23 * 3_600_000;

export const noAccess = (e: unknown) =>
  e instanceof ShopifyGone || e instanceof ShopifyDenied;

/**
 * What was sent for a case of a store, or is done on it. While there is one,
 * nothing else of the case ever goes out: `pending` and `in_doubt` are not settled,
 * and `refused` is a person's word that it did not go out. What surely sent nothing
 * has no `sent_at`, and may be approved again. Null in a sample shop.
 */
export async function sentOf(tx: Tx, caseId: string) {
  const [found] = await tx
    .select({
      id: executions.id,
      state: executions.state,
      sentAt: executions.sentAt,
      /** How long ago it was sent, by the clock that wrote that down. */
      age: sql`extract(epoch from clock_timestamp() - ${executions.sentAt}) * 1000`.mapWith(
        Number,
      ),
      p: proposals,
      orderId: shopOrders.id,
      orderStatus: shopOrders.status,
      /** Until it is settled only a copy writes one, of what Shopify shows. */
      written: sql<boolean>`exists (select 1 from ${shopActions} where ${shopActions.executionId} = ${executions.id})`,
    })
    .from(executions)
    .innerJoin(proposals, eq(proposals.id, executions.proposalId))
    .leftJoin(shopOrders, eq(shopOrders.number, proposals.orderNumber))
    .where(
      and(
        eq(proposals.caseId, caseId),
        or(isNotNull(executions.sentAt), eq(executions.state, "done")),
        sql`exists (select 1 from ${stores})`,
      ),
    )
    .orderBy(asc(executions.sentAt))
    .limit(1);
  return found ?? null;
}
export type Sent = NonNullable<Awaited<ReturnType<typeof sentOf>>>;

/** Whether nobody has said yet what became of it. */
export const unsettled = (
  sent: Sent | null,
): sent is Sent & { state: "pending" | "in_doubt" } =>
  sent !== null && (sent.state === "pending" || sent.state === "in_doubt");

/** What one look at Shopify finds of it, or why there was none. */
export type Seen = Awaited<ReturnType<typeof look>> | "away" | "gone";
export const isShown = (seen: Seen) =>
  seen === "done" || typeof seen === "object";

/** Looks once, for a person who waits. No transaction may be open. */
export async function seenNow(
  workspaceId: string,
  { id, orderId, p }: Sent,
): Promise<Seen> {
  try {
    const ask = asking(workspaceId, AbortSignal.timeout(8_000));
    return await look(ask, orderId ?? "", id, {
      action: p.action,
      lines: p.lines,
      amountCents: p.amountCents ?? 0,
    });
  } catch (e) {
    logKind("looking again in Shopify", e);
    return noAccess(e) ? "gone" : "away";
  }
}

/** Stores how an execution of a store ended, and with it its case. Both are locked. */
export async function end(
  tx: Tx,
  { p, id }: { p: StoredProposal; id: string },
  state: Exclude<State, "pending">,
) {
  const held = state === "refused" || state === "undone";
  await tx
    .update(executions)
    .set({ state, updatedAt: sql`now()`, ...(held && { sentAt: null }) })
    .where(eq(executions.id, id));
  if (state !== "done") return;
  // Someone can have taken it over since, or its words can be gone.
  await tx
    .update(cases)
    .set({ state: "closed", reply: p.reply })
    .where(
      and(
        eq(cases.id, p.caseId),
        inArray(cases.state, ["working", "waiting"]),
        isNull(cases.blankedAt),
      ),
    );
}

/**
 * Writes down a refund or a cancellation that went out, and closes its case. The
 * copy can fail, and nobody may copy again, so it is written here too. A refund
 * that Shopify shows has Shopify's own id, so no copy adds it once more. A copy
 * finds no cancellation, only the refund that Shopify made with it. A case has one
 * action. Should it have one already, this is still done.
 */
export async function close(
  tx: Tx,
  { p, id, orderId }: { p: StoredProposal; id: string; orderId: string },
  /** What Shopify shows of a refund, or when it went out if nobody sees it there. */
  shown: Partial<Refunded> | null,
) {
  await tx
    .insert(shopActions)
    .values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      id: `act_${randomUUID()}`,
      caseId: p.caseId,
      orderId,
      kind: p.action === "cancel_order" ? "cancel_order" : "refund",
      amountCents: p.amountCents,
      lines: p.lines,
      executionId: id,
      ...shown,
    })
    .onConflictDoNothing();
  await end(tx, { p, id }, "done");
}

/**
 * Settles it on a person's word, and on what Shopify shows if it does. A refund
 * that only they saw is written down under an id of ours, as of when it was sent.
 * Once a copy has Shopify's own, that one counts instead: see `countedOnce`. One
 * that did not go out keeps its `sent_at`, so nothing of the case is ever sent
 * again.
 */
export async function settleOn(
  tx: Tx,
  { id, p, orderId, sentAt }: Sent,
  wentOut: boolean,
  seen: Seen,
) {
  if (!wentOut) {
    await tx
      .update(executions)
      .set({ state: "refused", updatedAt: sql`now()` })
      .where(eq(executions.id, id));
    return;
  }
  if (!orderId || !sentAt) throw new Error("settleOn: nothing was sent");
  const shown = typeof seen === "object" ? seen : { createdAt: sentAt };
  await close(tx, { p, id, orderId }, shown);
}
