import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { eq, sql } from "drizzle-orm";
import { RetryableError } from "workflow";
import { wasUndone } from "@/agent/cases";
import { changedSince, factsAllowed } from "@/asks/asks";
import { type Tx, withWorkspace } from "@/db/client";
import { cases, executions, shopActions, shopOrders } from "@/db/schema";
import { logKind } from "@/lib/log";
import { asking } from "@/shopify/access";
import {
  cancel,
  look,
  notCancellable,
  paymentOf,
  type Refunded,
  refund,
} from "@/shopify/act";
import { copyFor, tryCopy } from "@/shopify/copy";
import { examine, type StoredProposal } from "./actions";
import { doneByHand } from "./by-hand";
import {
  close,
  end,
  KEY_LASTS,
  noAccess,
  type State,
  sentElsewhere,
} from "./sent";
import { siteStopped } from "./site-stop";
import { stopped } from "./stop";

// What a store does with what `execute` has claimed. Only `execute` calls it.

type Word =
  | "done"
  | "in_doubt"
  | "refused"
  /** The order was no longer as it was when the action was allowed. */
  | "changed"
  | "paused"
  /** The owner of the site has stopped every real shop. */
  | "stopped"
  | "undone";
/** In a store it can come with why, in a sentence for a person. */
export type Outcome = Word | { refused: string } | { in_doubt: string };
/** A row is "undone" only where the order had changed: a person's undo leaves none. */
export const outcome = (state: State): Word => {
  if (state === "undone") return "changed";
  return state === "done" || state === "in_doubt" ? state : "refused";
};

/** What was claimed in a store. */
type Claimed = {
  p: StoredProposal;
  id: string;
  askId: string | null;
  /** Whether a person approved this very proposal on that ask. */
  approved: boolean;
};

/**
 * Locks the case and then its execution, in the order everyone does, and gives
 * the execution as it is then. `age` is how long ago its first request went out,
 * by the clock of the database, which also wrote that down.
 */
async function locked(tx: Tx, { p, id }: Claimed) {
  await tx
    .select({ id: cases.id })
    .from(cases)
    .where(eq(cases.id, p.caseId))
    .for("update");
  await tx
    .select({ id: executions.id })
    .from(executions)
    .where(eq(executions.id, id))
    .for("update");
  // Read once both are held, or the age would be from before the wait.
  const [row] = await tx
    .select({
      state: executions.state,
      sentAt: executions.sentAt,
      age: sql`extract(epoch from clock_timestamp() - ${executions.sentAt}) * 1000`.mapWith(
        Number,
      ),
    })
    .from(executions)
    .where(eq(executions.id, id));
  return row;
}

const anyStop = async (tx: Tx) =>
  (await siteStopped(tx)) || (await stopped(tx));

/** Why nothing may go out on this right now, or null. */
async function heldBack(tx: Tx, { p, askId }: Claimed) {
  if (askId && (await wasUndone(tx, p.caseId, askId))) return "undone";
  if (await siteStopped(tx)) return "stopped";
  return (await stopped(tx)) ? "paused" : null;
}

/**
 * Whether it is still what the person approved. It locks the order, or for a
 * reply the case alone, and no copy for this case gets past that. "undone" when
 * the order is not as they saw it, "refused" when it can no longer be done.
 */
async function asApproved(tx: Tx, { p, askId }: Claimed) {
  const checked = await examine(tx, p.caseId, p);
  const seen = await factsAllowed(tx, p.caseId, askId, null);
  // A reply can rest on no order. Money without what the person saw may not go.
  const changed =
    (!seen && p.action !== "reply_only") ||
    (await changedSince(tx, p.caseId, seen, p.orderNumber)).length > 0;
  if (changed) return "undone";
  return checked.ok ? "yes" : "refused";
}

/** A reply leaves nothing in Shopify, so it goes out as it is written down. */
export const replyInStore = (
  workspaceId: string,
  c: Claimed,
): Promise<Outcome> =>
  withWorkspace(workspaceId, async (tx) => {
    if (doneByHand(c.p.action))
      throw new Error(`execute: ${c.p.action} only closes with its row`);
    const row = await locked(tx, c);
    if (row.state !== "pending") return outcome(row.state);
    const held = await heldBack(tx, c);
    if (held) return held;
    const fits = await asApproved(tx, c);
    const state = fits === "yes" ? "done" : fits;
    await end(tx, c, state);
    return outcome(state);
  });

/**
 * Writes down what staff did in Shopify with their own hands, and closes its
 * case. Nothing is sent, so this is part of the claim itself: either all of it is
 * there or nothing. The order is not looked at again, as what they did has changed
 * it, and none of it is a refund.
 */
export async function writeDown(tx: Tx, c: Claimed): Promise<"done"> {
  const { p, id } = c;
  const { action, amountCents, lines } = p;
  if (!doneByHand(action)) throw new Error(`Not done by hand: ${action}`);
  const [order] = await tx
    .select({ id: shopOrders.id, workspaceId: shopOrders.workspaceId })
    .from(shopOrders)
    .where(eq(shopOrders.number, p.orderNumber ?? 0));
  // Nobody could have approved it.
  if (!order) throw new Error("writeDown: no such order");
  await tx.insert(shopActions).values({
    workspaceId: order.workspaceId,
    id: `act_${randomUUID()}`,
    caseId: p.caseId,
    orderId: order.id,
    kind: action,
    amountCents,
    lines,
    executionId: id,
  });
  await end(tx, c, "done");
  return "done";
}

/** Another attempt may be at a request that is younger than this. */
const YOUNG = 30_000;
/** How often Shopify is asked in a row what became of a request, and how long. */
const LOOKS = 4;
const LOOKING = 10_000;

/** For the step to be run again. The run stores this one, so it holds nothing. */
const later = () =>
  new RetryableError("Shopify has yet to say what became of it", {
    retryAfter: "30s",
  });

/**
 * Gives money back in Shopify, or cancels an order and gives back all that is
 * left, once. Before the first request goes out, its time is stored in `sent_at`.
 * While that is null nothing was sent. From then on Shopify is asked what it has
 * of this execution before anything else happens, and only what it does not have,
 * on an order that is still as it was approved, is sent again: with the same words
 * and the same key, for which Shopify acts once. A cancellation has no key, but
 * Shopify cancels an order only once. No transaction is open while Shopify is
 * asked.
 * Of one order only one case at a time has something out there that a person can
 * still settle: the others wait, and see then what it did. So what is sent again
 * needs no look at the other cases: since its first request none of them could
 * send. Those that no longer wait for it end that. Once a copy has found it, the
 * order is not as it was approved, and for a case without its words nothing can be
 * copied: neither is sent again.
 * "refused" means that it surely did nothing. What is unclear is tried again, and
 * on the last try it is in doubt. "again" when another attempt has changed the
 * row in the meantime.
 */
export async function executeInStore(
  workspaceId: string,
  c: Claimed,
  lastTry: boolean,
): Promise<Outcome | "again"> {
  const { p, id, approved } = c;
  const amountCents = p.amountCents ?? 0;
  const cancels = p.action === "cancel_order";
  const what = cancels ? "cancellation in Shopify" : "refund in Shopify";
  const work = <T>(fn: (tx: Tx) => Promise<T>) =>
    withWorkspace(workspaceId, fn);
  const { row, order } = await work(async (tx) => {
    const [order] = await tx
      .select({ id: shopOrders.id })
      .from(shopOrders)
      .where(eq(shopOrders.number, p.orderNumber ?? 0));
    return { row: await locked(tx, c), order };
  });
  if (row.state !== "pending") return "again";
  // Nobody could have approved it.
  if (!order) throw new Error("executeInStore: no such order");
  const orderId = order.id;
  /** What a look found that Shopify made of it, unless it is a cancellation. */
  let refunded: Refunded | null = null;

  if (!row.sentAt) {
    /** Nothing was sent, so this is sure, unless another attempt has begun. */
    const refuse = (why: string) =>
      work(async (tx) => {
        const now = await locked(tx, c);
        if (now.state !== "pending" || now.sentAt) return "again" as const;
        await end(tx, c, "refused");
        return { refused: why };
      });
    /** Why it does not go out by what is stored here, or null. */
    const whyNot = async (tx: Tx) => {
      const now = await locked(tx, c);
      if (now.state !== "pending" || now.sentAt) return "again";
      const held = await heldBack(tx, c);
      if (held) return held;
      // Whoever sends stores its time while it holds the order, so of two cases
      // the second one finds the first here. Asked before the order is compared:
      // if the first is done by now, its row is the change that is found there.
      await tx
        .select({ id: shopOrders.id })
        .from(shopOrders)
        .where(eq(shopOrders.id, orderId))
        .for("update");
      const others = await sentElsewhere(
        tx,
        p.caseId,
        [p.orderNumber ?? 0],
        c.askId,
      );
      if (others.some((o) => o.open)) return "beside";
      const fits = await asApproved(tx, c);
      if (fits === "yes" && others.some((o) => o.unread)) {
        // The question that follows warns, and a yes to that is newer.
        await end(tx, c, "refused");
        return {
          refused:
            "Something for another case of this order can still turn up, and that wasn't known when this was approved. So nothing was sent for this one.",
        };
      }
      if (fits === "yes") return null;
      await end(tx, c, fits);
      return outcome(fits);
    };
    /** Another case may have changed the order, and nobody knows yet. */
    const beside = () => {
      if (!lastTry) throw later();
      return refuse(
        "Something for another case of this order may have gone out, so nothing was sent for this one.",
      );
    };
    // What the last copy saw is told as what changed. Shopify would only say that
    // it no longer fits.
    const known = cancels && (await work(whyNot));
    if (known) return known === "beside" ? beside() : known;
    // Read before `sent_at` is stored, so that whatever goes wrong here surely
    // sent nothing.
    let request: Request | string;
    try {
      request = await prepared();
    } catch (e) {
      logKind(`before a ${what}`, e);
      if (noAccess(e)) return refuse("Shopify no longer lets Shepley in.");
      if (lastTry)
        return refuse("Shopify gave no usable answer, so nothing was sent.");
      throw later();
    }
    if (typeof request === "string") return refuse(request);
    const begun = await work(async (tx) => {
      const why = await whyNot(tx);
      if (why) return why;
      const [{ sentAt }] = await tx
        .update(executions)
        .set({ sentAt: sql`clock_timestamp()`, updatedAt: sql`now()` })
        .where(eq(executions.id, id))
        .returning({ sentAt: executions.sentAt });
      return sentAt as Date;
    });
    if (begun === "beside") return beside();
    if (!(begun instanceof Date)) return begun;
    return settle(() => send(begun, request, true));
  }
  const { sentAt } = row;
  return settle(async () => {
    const found = await lookUp();
    if (found !== "nothing") return found;
    if (row.age > KEY_LASTS) return "in_doubt";
    // Neither stop is told as one here: the site's says that nothing went out,
    // which nobody knows, and the shop's own would keep it from a person until
    // somebody ends it.
    if (row.age < YOUNG || !approved || (await work(anyStop))) return "later";
    await copyFor(workspaceId, p.caseId);
    const request = await prepared();
    if (typeof request === "string") {
      // Perhaps because of this very request, a moment after the look.
      const now = await lookUp();
      return now === "nothing" ? "later" : now;
    }
    const go = await work(async (tx) => {
      const now = await locked(tx, c);
      if (now.state !== "pending" || +(now.sentAt ?? 0) !== +sentAt)
        return "again";
      if (now.age > KEY_LASTS) return "in_doubt";
      const held = await heldBack(tx, c);
      if (held) return "later";
      return (await asApproved(tx, c)) === "yes" ? "yes" : "changed";
    });
    if (go === "yes") return send(sentAt, request, false);
    if (go !== "changed") return go;
    // Perhaps by this very request, a moment after the look.
    const now = await lookUp();
    return now === "nothing" ? "in_doubt" : now;
  });

  type Found =
    | Outcome
    | "again"
    | "later"
    | "under_way"
    | "unfinished"
    | "other"
    | "not_ours";
  /** Sends it, first at this time. */
  type Request = (at: Date) => ReturnType<typeof refund>;

  /** The request, or why there can be none by what Shopify shows now. */
  async function prepared(): Promise<Request | string> {
    const ask = asking(workspaceId);
    if (cancels)
      return (
        (await notCancellable(ask, orderId, amountCents)) ??
        (() => cancel(ask, orderId, id))
      );
    const payment = await paymentOf(ask, orderId);
    if (!payment)
      return "Shopify shows no single payment that this could go back to.";
    return (at) =>
      refund(ask, {
        orderId,
        payment,
        lines: p.lines,
        amountCents,
        executionId: id,
        key: `${id}:${+at}`,
      });
  }

  /** What Shopify has of it. After a success it can need a moment to show it. */
  async function lookUp(sent = false) {
    const time = AbortSignal.timeout(LOOKING);
    const ask = asking(workspaceId, time);
    for (let looks = 1; ; looks++) {
      const found = await look(ask, orderId, id, {
        action: p.action,
        lines: p.lines,
        amountCents,
      });
      if (typeof found === "object") {
        refunded = found;
        return "done";
      }
      const waits =
        found === "under_way" ||
        found === "unfinished" ||
        (sent && found === "nothing");
      if (!waits || looks === LOOKS) return found;
      await pause(2 ** (looks - 1) * 1_000, undefined, { signal: time });
    }
  }

  /** Sends it, and believes only what Shopify then shows. */
  async function send(
    at: Date,
    request: Request,
    first: boolean,
  ): Promise<Found> {
    let said: Awaited<ReturnType<Request>> | null = null;
    try {
      said = await request(at);
    } catch (e) {
      if (noAccess(e)) throw e;
      logKind(what, e);
    }
    const found = await lookUp(said === "sent");
    if (found !== "nothing") return found;
    if (!first || said === null || said === "sent") return "later";
    // Only the very first request, and only while no other attempt can have sent
    // one, is known to be all there was.
    const { refused } = said;
    return work(async (tx) => {
      const now = await locked(tx, c);
      if (now.state !== "pending" || +(now.sentAt ?? 0) !== +at) return "again";
      if (now.age >= YOUNG) return "later";
      await end(tx, c, "refused");
      return { refused: `Shopify said: ${refused}` };
    });
  }

  /** What follows from it, once something may have gone out. */
  async function settle(act: () => Promise<Found>): Promise<Outcome | "again"> {
    let found = await act().catch((e): Found => {
      logKind(what, e);
      return noAccess(e) ? "in_doubt" : "later";
    });
    if (found === "under_way" || found === "unfinished") found = "later";
    if (found === "later" && !lastTry) throw later();
    const others = found === "not_ours";
    if (found === "later" || found === "other" || found === "not_ours")
      found = "in_doubt";
    if (found !== "done" && found !== "in_doubt") return found;
    const state = found;
    if (state === "done") await tryCopy(workspaceId, p.caseId);
    return work(async (tx) => {
      if ((await locked(tx, c)).state !== "pending") return "again";
      if (state === "done") await close(tx, { p, id, orderId }, refunded);
      // Its case goes on until a person has been asked about it.
      else await end(tx, c, state);
      return others
        ? { in_doubt: `Order ${p.orderNumber} was cancelled, but not by me.` }
        : state;
    });
  }
}
