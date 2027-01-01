import { randomUUID } from "node:crypto";
import {
  and,
  asc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  sql,
} from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopCustomers,
  shopOrders,
  stores,
} from "@/db/schema";
import { actionNouns } from "@/lib/format";
import { logKind } from "@/lib/log";
import { asking } from "@/shopify/access";
import { look, type Refunded, sameItems } from "@/shopify/act";
import { ShopifyDenied, ShopifyGone } from "@/shopify/calls";
import type { StoredProposal } from "./actions";
import { doneByHand } from "./by-hand";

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
 * Whether the last copy of the order is newer than the end of this execution, null
 * when nobody knows. What Shopify showed then counts until a newer copy, and from
 * there on the copy. A copy has the time at which it began, and an execution the
 * time after the look that ended it, both by the clock of the database. So at the
 * very same time the copy is newer. One that did not show the order left it as it
 * was, of a time that is not stored, and `blank_now` takes the time away.
 */
export const copyIsNewer = sql<
  boolean | null
>`(select case when ${shopCustomers.copiedAt} < ${executions.updatedAt} then false when ${shopCustomers.copiedAt} >= ${executions.updatedAt} and not ${shopOrders.hidden} then true end from ${shopCustomers} where ${shopCustomers.id} = ${shopOrders.customerId})`;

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
      orderMisfit: shopOrders.misfit,
      orderHidden: shopOrders.hidden,
      copyIsNewer,
      /** Whose copy the order is from. */
      customerId: shopOrders.customerId,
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

/** Whether a person has the case, or is asked: then it may be done by hand. */
export const inHands = (state: (typeof cases.$inferSelect)["state"]) =>
  state === "waiting" || state === "taken_over";

/**
 * Those of these cases for which money or goods may have gone out, and a person has
 * to know: something was sent, or staff said that it is done. While Shepley is
 * still on it, only what nobody knows of. For a list, in one query. What came of it
 * tells `sentOf`.
 */
export async function mayBeOut(tx: Tx, caseIds: string[]) {
  const made = await tx
    .select({
      caseId: proposals.caseId,
      itsState: cases.state,
      action: proposals.action,
      state: executions.state,
      sentAt: executions.sentAt,
      answered: decisions.askId,
    })
    .from(proposals)
    .innerJoin(cases, eq(cases.id, proposals.caseId))
    .leftJoin(executions, eq(executions.proposalId, proposals.id))
    .leftJoin(decisions, eq(decisions.proposalId, proposals.id))
    .where(inArray(proposals.caseId, caseIds));
  return new Set(
    made
      .filter(
        (p) =>
          p.state === "in_doubt" ||
          (inHands(p.itsState) &&
            (p.sentAt ||
              p.state === "done" ||
              (p.answered && doneByHand(p.action)))),
      )
      .map((p) => p.caseId),
  );
}

/** Whether nobody has said yet what became of it. */
export const unsettled = (
  sent: Sent | null,
): sent is Sent & { state: "pending" | "in_doubt" } =>
  sent !== null && (sent.state === "pending" || sent.state === "in_doubt");

/**
 * What other cases sent on these orders, for as long as it can still turn up
 * without anybody here knowing. While one is `open` nobody has said what became of
 * it, and no other refund or cancellation of its order goes out. That holds only
 * while somebody still can. Where a person said that it didn't go out, or its case
 * lost its words and can't be answered any more, it only warns. Nothing is said of
 * one that a copy has found: it is in the comparison of the order, whether its own
 * question is answered or not. A refund with our note that does not fit is no such
 * one, and has no `execution_id`.
 * `unread` is whether the yes on this ask is older than what it warns of. Each
 * other case comes to that once, so it can't go round and round. The database
 * compares: a Date has no microseconds.
 * It locks nothing. Whoever sends has the order locked before this, and compares
 * the order after it: what is settled in between is then in the comparison.
 */
export async function sentElsewhere(
  tx: Tx,
  caseId: string,
  orderNumbers: number[],
  askId: string | null = null,
) {
  const denied = eq(executions.state, "refused");
  const open = sql<boolean>`(not ${denied} and ${cases.blankedAt} is null)`;
  // The answer is stored in the same moment as the state that follows from it.
  const since = sql`case when ${denied} then ${executions.updatedAt} else ${cases.blankedAt} end`;
  const found = await tx
    .selectDistinct({
      number: shopOrders.number,
      action: proposals.action,
      open,
      denied: sql<boolean>`${denied}`,
      unread: sql<
        boolean | null
      >`${since} >= (select ${decisions.createdAt} from ${decisions} where ${decisions.askId} = ${askId})`,
    })
    .from(executions)
    .innerJoin(proposals, eq(proposals.id, executions.proposalId))
    .innerJoin(cases, eq(cases.id, proposals.caseId))
    .innerJoin(shopOrders, eq(shopOrders.number, proposals.orderNumber))
    .where(
      and(
        inArray(shopOrders.number, orderNumbers),
        ne(proposals.caseId, caseId),
        isNotNull(executions.sentAt),
        inArray(executions.state, ["pending", "in_doubt", "refused"]),
        sql`not exists (select 1 from ${shopActions} where ${shopActions.executionId} = ${executions.id})`,
        // A copy ties no cancellation to its case, but shows a cancelled order.
        or(
          open,
          ne(proposals.action, "cancel_order"),
          ne(shopOrders.status, "cancelled"),
        ),
      ),
    );
  return found.map(({ number, action, open, denied, unread }) => {
    const started = `A ${actionNouns[action]} for another case of this order was started, and`;
    const look = `look at order ${number} in Shopify first.`;
    return {
      number,
      open,
      unread: !open && unread === true,
      says: open
        ? `${started} it isn't clear yet whether it went out. Until it is, Shepley sends no other refund or cancellation on this order.`
        : denied
          ? `${started} a person said that it didn't go out. It can still turn up, so ${look}`
          : `${started} nobody could confirm whether it went out. That case can't be answered any more, so ${look}`,
    };
  });
}

/** What one look at Shopify finds of it, or why there was none. */
export type Seen = Awaited<ReturnType<typeof look>> | "away" | "gone";
export const isShown = (seen: Seen) =>
  seen === "done" || typeof seen === "object";

/** Looks once, for eight seconds at most. No transaction may be open. */
export async function seenNow(
  workspaceId: string,
  { id, orderId, p }: Sent,
): Promise<Seen> {
  try {
    return await look(asking(workspaceId), orderId ?? "", id, {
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
  shown: (Partial<Refunded> & { sameAs?: string | null }) | null,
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

type Money = Pick<
  typeof shopActions.$inferSelect,
  "amountCents" | "lines" | "createdAt"
>;
/**
 * Whether a refund without a note of ours can be the one a person meant, who said
 * that what was sent then went out. Shopify's clock is not ours, so it can be
 * five minutes off.
 */
export const canBeMeant = (word: Money, refund: Money) =>
  refund.amountCents === word.amountCents &&
  +refund.createdAt >= +word.createdAt - 5 * 60_000 &&
  sameItems(refund.lines, word.lines);

/**
 * The refund that staff gave themselves, which a copy had before a person's word
 * about it, or null. One that our note ties to an execution is no such one, nor is
 * one that another word stands for. This holds on to the order, so no copy and no
 * other word takes the same one meanwhile.
 */
async function meantBy(tx: Tx, orderId: string, word: Money) {
  await tx
    .select({ id: shopOrders.id })
    .from(shopOrders)
    .where(eq(shopOrders.id, orderId))
    .for("update");
  const all = await tx
    .select()
    .from(shopActions)
    .where(
      and(eq(shopActions.orderId, orderId), eq(shopActions.kind, "refund")),
    )
    .orderBy(asc(shopActions.createdAt));
  const taken = all.map((r) => r.sameAs);
  const found = all.find(
    (r) =>
      !r.caseId && !r.sameAs && !taken.includes(r.id) && canBeMeant(word, r),
  );
  return found?.id ?? null;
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
  if (typeof seen === "object") return close(tx, { p, id, orderId }, seen);
  const word = { ...p, createdAt: sentAt };
  const sameAs =
    p.action === "refund" ? await meantBy(tx, orderId, word) : null;
  await close(tx, { p, id, orderId }, { createdAt: sentAt, sameAs });
}
