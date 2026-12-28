import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { and, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { RetryableError } from "workflow";
import { wasUndone } from "@/agent/cases";
import { changedSince, type Facts, factsAllowed } from "@/asks/asks";
import { type Tx, withWorkspace } from "@/db/client";
import {
  cases,
  decisions,
  executions,
  proposals,
  shopOrders,
  workspaceSettings,
} from "@/db/schema";
import { atVolume, movesMoney } from "@/gate/gate";
import { currentLimits } from "@/gate/limits";
import { logKind } from "@/lib/log";
import { asking } from "@/shopify/access";
import { look, type Paid, paymentOf, refund } from "@/shopify/act";
import { ShopifyDenied, ShopifyGone } from "@/shopify/calls";
import { copyFor, tryCopy } from "@/shopify/copy";
import { canDo, examine, type StoredProposal } from "./actions";
import { type Provider, sampleShopProvider } from "./provider";
import { siteStopped } from "./site-stop";
import { stopped } from "./stop";
import { storeOf } from "./store";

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
/** Refused in a store, it can come with why, in a sentence for a person. */
type Outcome = Word | { refused: string };
type State = (typeof executions.$inferSelect)["state"];
/** A row is "undone" only where the order had changed: a person's undo leaves none. */
const outcome = (state: State): Word => {
  if (state === "undone") return "changed";
  return state === "done" || state === "in_doubt" ? state : "refused";
};

/**
 * Whether a person approved this again after it did not go out. Both times are
 * the database's, and a step that is only tried again has the older decision.
 */
async function approvedSince(tx: Tx, executionId: string, askId: string) {
  const [found] = await tx
    .select({ askId: decisions.askId })
    .from(executions)
    .innerJoin(
      decisions,
      and(
        eq(decisions.workspaceId, executions.workspaceId),
        eq(decisions.proposalId, executions.proposalId),
        gt(decisions.createdAt, executions.updatedAt),
      ),
    )
    .where(
      and(
        eq(executions.id, executionId),
        inArray(executions.state, ["refused", "undone"]),
        eq(decisions.askId, askId),
      ),
    );
  return Boolean(found);
}

/** Whether a person approved this very proposal on this ask. */
async function approvedOn(tx: Tx, askId: string | null, proposalId: string) {
  if (!askId) return false;
  const [found] = await tx
    .select({ askId: decisions.askId })
    .from(decisions)
    .where(
      and(
        eq(decisions.askId, askId),
        eq(decisions.proposalId, proposalId),
        inArray(decisions.choice, ["approve", "change"]),
      ),
    );
  return Boolean(found);
}

/**
 * Whether the shop let as much through by itself as it does without a person.
 * The gate counted too, but seconds before, and tickets that came together all
 * counted the same. So whatever goes out alone counts again here, one at a time
 * for each shop: who has the lock sees what went out before it, and holds it
 * until its own action is stored.
 */
async function pastVolume(tx: Tx, caseId: string): Promise<boolean> {
  // ponytail: one lock for a whole shop, held while the provider acts. With a
  // slow provider and many tickets, count what is about to go out instead.
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('volume:' || current_setting('app.workspace_id', true)))`,
  );
  // The time what goes out is stored with. After a wait for the lock past
  // midnight, a later one would count a day that this does not belong to.
  const [c] = await tx
    .select({
      customerId: cases.customerId,
      now: sql`extract(epoch from now()) * 1000`.mapWith(Number),
    })
    .from(cases)
    .where(eq(cases.id, caseId));
  const limits = await currentLimits(tx);
  const then = new Date(c.now);
  // Nobody reads why, so the currency of the words does not matter.
  const past = await atVolume(tx, limits, c.customerId, then, "USD");
  return past !== null;
}

/**
 * Carries out one proposal at most once, in three short transactions: claim
 * it, act, record. If the process dies after the provider acted but before the
 * record, the next attempt asks the provider before acting again. When even
 * the provider cannot say, the case is in doubt and a person must look.
 * While an admin has stopped all runs it carries out nothing and says so, and
 * nothing a person approved on askId and then undid ever goes out.
 * Nor does anything whose order is not as it was when the action was allowed:
 * as the person saw it, or as in `facts` where the gate let it through alone.
 * What the gate let through alone is also refused past the shop's volume.
 * What did not go out stays so until a person approves it again.
 * In a real shop nothing goes out without a person's approval of this very one:
 * whoever calls this, the rest is refused, and so is what `canDo` does not name.
 * There a reply is held against its order too, as the shop's staff can change it.
 * Nor is anything of one claimed while the owner of the site has stopped them
 * all. What has ended is still told as it ended, and what may have reached
 * Shopify is looked up all the same.
 * Throws when the caller should try again: the action surely did not happen, or
 * in a store nobody can say yet. On the `lastTry` that is in doubt.
 */
export async function execute(
  workspaceId: string,
  proposalId: string,
  provider: Provider = sampleShopProvider,
  askId: string | null = null,
  facts: Facts | null = null,
  lastTry = false,
): Promise<Outcome> {
  const claim = await withWorkspace(workspaceId, async (tx) => {
    const [p] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    if (!p) throw new Error(`execute: no proposal ${proposalId}`);
    // The case first, as everywhere, so two claims on one case queue here.
    await tx
      .select({ id: cases.id })
      .from(cases)
      .where(eq(cases.id, p.caseId))
      .for("update");
    const store = (await storeOf(tx)) !== null;
    const siteStop = store && (await siteStopped(tx));
    const approved = store && (await approvedOn(tx, askId, proposalId));
    const [mine] = await tx
      .select({
        id: executions.id,
        state: executions.state,
        sentAt: executions.sentAt,
      })
      .from(executions)
      .where(eq(executions.proposalId, proposalId));
    // Whatever holds now, it may have gone out before, and Shopify knows.
    if (store && mine?.state === "pending" && mine.sentAt)
      return { p, id: mine.id, fresh: false, store, approved };
    if (store && !siteStop && !(canDo(p.action) && approved)) return "refused";
    const again =
      mine && askId ? await approvedSince(tx, mine.id, askId) : false;
    if (mine && mine.state !== "pending" && !again) return outcome(mine.state);
    if (askId && (await wasUndone(tx, p.caseId, askId))) return "undone";
    // Before anything is stored, so the same proposal can go out later.
    if (siteStop) return "stopped";
    const [settings] = await tx
      .select({ paused: workspaceSettings.paused })
      .from(workspaceSettings);
    if (settings?.paused) return "paused";
    if (mine && !again)
      return { p, id: mine.id, fresh: false, store, approved };

    // A claim that sent nothing to Shopify is no reason to keep the case from
    // what a person chose instead. Its own attempt finds that it has ended.
    if (store)
      await tx
        .update(executions)
        .set({ state: "refused", updatedAt: sql`now()` })
        .where(
          and(
            eq(executions.state, "pending"),
            isNull(executions.sentAt),
            inArray(
              executions.proposalId,
              tx
                .select({ id: proposals.id })
                .from(proposals)
                .where(eq(proposals.caseId, p.caseId)),
            ),
          ),
        );

    // Only one proposal per case is ever carried out.
    const [other] = await tx
      .select({ id: executions.id })
      .from(executions)
      .innerJoin(
        proposals,
        and(
          eq(proposals.workspaceId, executions.workspaceId),
          eq(proposals.id, executions.proposalId),
        ),
      )
      .where(
        and(
          eq(proposals.caseId, p.caseId),
          inArray(executions.state, ["pending", "done", "in_doubt"]),
        ),
      )
      .limit(1);
    if (other) return "refused";
    if (mine) {
      await tx
        .update(executions)
        .set({ state: "pending", updatedAt: sql`now()` })
        .where(eq(executions.id, mine.id));
      return { p, id: mine.id, fresh: false, store, approved };
    }
    const id = `exe_${randomUUID()}`;
    await tx.insert(executions).values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      id,
      proposalId,
      state: "pending",
    });
    return { p, id, fresh: true, store, approved };
  });
  if (typeof claim === "string") return claim;

  const { p, id, fresh, store, approved } = claim;
  const stored: StoredProposal = {
    id: p.id,
    caseId: p.caseId,
    hash: p.hash,
    action: p.action,
    orderNumber: p.orderNumber,
    lines: p.lines,
    amountCents: p.amountCents,
    clauses: p.clauses,
    reply: p.reply,
  };
  if (store) {
    const c = { p: stored, id, askId, approved };
    const ended =
      p.action === "refund"
        ? await executeInStore(workspaceId, c, lastTry)
        : await replyInStore(workspaceId, c);
    // Another attempt was faster, so it is told as it is by now.
    return ended === "again"
      ? execute(workspaceId, proposalId, provider, askId, facts, lastTry)
      : ended;
  }
  const set = (state: State, providerRef: string | null = null) =>
    withWorkspace(workspaceId, async (tx) => {
      await tx
        .update(executions)
        .set({ state, providerRef, updatedAt: new Date() })
        .where(eq(executions.id, id));
      if (state === "done")
        await tx
          .update(cases)
          .set({ state: "closed", reply: p.reply })
          .where(eq(cases.id, p.caseId));
      if (state === "in_doubt")
        await tx
          .update(cases)
          .set({ state: "in_doubt" })
          .where(eq(cases.id, p.caseId));
    });

  let acted: { ref: string | null } | State;
  try {
    acted = await withWorkspace(workspaceId, async (tx) => {
      // Two attempts on one execution queue here; the second finds the first.
      const [row] = await tx
        .select({ state: executions.state })
        .from(executions)
        .where(eq(executions.id, id))
        .for("update");
      if (row.state !== "pending") return row.state;
      if (!fresh) {
        const found = await provider.lookup(tx, id);
        if (found) return found;
      }
      // This locks the order, so what is compared next stays as it is.
      const checked = await examine(tx, p.caseId, stored);
      const seen = await factsAllowed(tx, p.caseId, askId, facts);
      const changed =
        p.action !== "reply_only" &&
        (await changedSince(tx, p.caseId, seen, p.orderNumber)).length > 0;
      // The flow always has facts for what the gate let through alone. Only an
      // eval without the gate has neither, and it measures what is not held.
      const past =
        checked.ok &&
        !changed &&
        askId === null &&
        facts !== null &&
        movesMoney(p.action) &&
        (await pastVolume(tx, p.caseId));
      if (!checked.ok || changed || past) {
        // Perhaps because an overlapping attempt has acted since the claim.
        const found = fresh ? await provider.lookup(tx, id) : null;
        if (found) return found;
        // ponytail: this trusts a lookup that finds nothing, as the sample shop
        // is in this database. What an earlier attempt sent to a shop outside of
        // it may still be on its way, so a store goes through `executeInStore`.
        const state = changed ? "undone" : "refused";
        await tx
          .update(executions)
          .set({ state, updatedAt: sql`now()` })
          .where(eq(executions.id, id));
        return state;
      }
      if (p.action === "reply_only") return { ref: null };
      return provider.apply(tx, id, stored);
    });
  } catch (error) {
    // It may or may not have happened. Ask the provider, once.
    let found: { ref: string } | null;
    try {
      found = await withWorkspace(workspaceId, (tx) => provider.lookup(tx, id));
    } catch {
      await set("in_doubt");
      return "in_doubt";
    }
    if (!found) throw error;
    acted = found;
  }
  if (typeof acted === "string") return outcome(acted);

  await set("done", acted.ref);
  return "done";
}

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

/** Stores how an execution of a store ended, and with it its case. Both are locked. */
async function end(
  tx: Tx,
  { p, id }: Claimed,
  state: Exclude<State, "pending">,
) {
  const held = state === "refused" || state === "undone";
  await tx
    .update(executions)
    .set({ state, updatedAt: sql`now()`, ...(held && { sentAt: null }) })
    .where(eq(executions.id, id));
  if (held) return;
  // Someone can have taken it over since, or its words can be gone.
  await tx
    .update(cases)
    .set(
      state === "done"
        ? { state: "closed", reply: p.reply }
        : { state: "in_doubt" },
    )
    .where(
      and(
        eq(cases.id, p.caseId),
        inArray(cases.state, ["working", "waiting"]),
        isNull(cases.blankedAt),
      ),
    );
}

/** A reply leaves nothing in Shopify, so it goes out as it is written down. */
const replyInStore = (workspaceId: string, c: Claimed): Promise<Outcome> =>
  withWorkspace(workspaceId, async (tx) => {
    const row = await locked(tx, c);
    if (row.state !== "pending") return outcome(row.state);
    const held = await heldBack(tx, c);
    if (held) return held;
    const fits = await asApproved(tx, c);
    const state = fits === "yes" ? "done" : fits;
    await end(tx, c, state);
    return outcome(state);
  });

/** Another attempt may be at a request that is younger than this. */
const YOUNG = 30_000;
/** Shopify knows a key for 24 hours. After that the same request acts again. */
const KEY_LASTS = 23 * 3_600_000;
/** How often Shopify is asked in a row what became of a request, and how long. */
const LOOKS = 4;
const LOOKING = 10_000;

const noAccess = (e: unknown) =>
  e instanceof ShopifyGone || e instanceof ShopifyDenied;
/** For the step to be run again. The run stores this one, so it holds nothing. */
const later = () =>
  new RetryableError("Shopify has yet to say what became of it", {
    retryAfter: "30s",
  });

/**
 * Gives money back in Shopify, once. Before the first request goes out, its time
 * is stored in `sent_at`. While that is null nothing was sent. From then on
 * Shopify is asked what it has of this execution before anything else happens,
 * and only what it does not have, on an order that is still as it was approved,
 * is sent again: with the same words and the same key, for which Shopify acts
 * once. No transaction is open while Shopify is asked.
 * "refused" means that it surely did nothing. What is unclear is tried again, and
 * on the last try it is in doubt. "again" when another attempt has changed the
 * row in the meantime.
 */
async function executeInStore(
  workspaceId: string,
  c: Claimed,
  lastTry: boolean,
): Promise<Outcome | "again"> {
  const { p, id, approved } = c;
  const amountCents = p.amountCents ?? 0;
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

  if (!row.sentAt) {
    /** Nothing was sent, so this is sure, unless another attempt has begun. */
    const refuse = (why: string) =>
      work(async (tx) => {
        const now = await locked(tx, c);
        if (now.state !== "pending" || now.sentAt) return "again" as const;
        await end(tx, c, "refused");
        return { refused: why };
      });
    // Read before `sent_at` is stored, so that whatever goes wrong here surely
    // sent nothing.
    let payment: Paid | null;
    try {
      payment = await paymentOf(asking(workspaceId), orderId);
    } catch (e) {
      logKind("reading a payment", e);
      if (noAccess(e)) return refuse("Shopify no longer lets Shepley in.");
      throw later();
    }
    if (!payment)
      return refuse(
        "Shopify shows no single payment that this could go back to.",
      );
    const begun = await work(async (tx) => {
      const now = await locked(tx, c);
      if (now.state !== "pending" || now.sentAt) return "again";
      const held = await heldBack(tx, c);
      if (held) return held;
      const fits = await asApproved(tx, c);
      if (fits !== "yes") {
        await end(tx, c, fits);
        return outcome(fits);
      }
      const [{ sentAt }] = await tx
        .update(executions)
        .set({ sentAt: sql`clock_timestamp()`, updatedAt: sql`now()` })
        .where(eq(executions.id, id))
        .returning({ sentAt: executions.sentAt });
      return sentAt as Date;
    });
    if (!(begun instanceof Date)) return begun;
    return settle(() => send(begun, payment, true));
  }
  const { sentAt } = row;
  return settle(async () => {
    const found = await lookUp();
    if (found !== "nothing") return found;
    if (row.age > KEY_LASTS) return "in_doubt";
    if (await work(stopped)) return "paused";
    // The site's stop never says "stopped" here: that tells a person that nothing
    // went out, and nobody knows.
    if (row.age < YOUNG || !approved || (await work(siteStopped)))
      return "later";
    await copyFor(workspaceId, p.caseId);
    const payment = await paymentOf(asking(workspaceId), orderId);
    if (!payment) return "later";
    const go = await work(async (tx) => {
      const now = await locked(tx, c);
      if (now.state !== "pending" || +(now.sentAt ?? 0) !== +sentAt)
        return "again";
      if (now.age > KEY_LASTS) return "in_doubt";
      const held = await heldBack(tx, c);
      if (held) return held === "paused" ? held : "later";
      return (await asApproved(tx, c)) === "yes" ? "yes" : "changed";
    });
    if (go === "yes") return send(sentAt, payment, false);
    if (go !== "changed") return go;
    // Perhaps by this very refund, a moment after the look.
    const now = await lookUp();
    return now === "nothing" ? "in_doubt" : now;
  });

  type Found = Outcome | "again" | "later" | "under_way" | "other";

  /** What Shopify has of it. After a success it can need a moment to show it. */
  async function lookUp(sent = false) {
    const time = AbortSignal.timeout(LOOKING);
    const ask = asking(workspaceId, time);
    for (let looks = 1; ; looks++) {
      const found = await look(ask, orderId, id, {
        lines: p.lines,
        amountCents,
      });
      const waits = found === "under_way" || (sent && found === "nothing");
      if (!waits || looks === LOOKS) return found;
      await pause(2 ** (looks - 1) * 1_000, undefined, { signal: time });
    }
  }

  /** Sends it, and believes only what Shopify then shows. */
  async function send(at: Date, payment: Paid, first: boolean): Promise<Found> {
    let said: Awaited<ReturnType<typeof refund>> | null = null;
    try {
      said = await refund(asking(workspaceId), {
        orderId,
        payment,
        lines: p.lines,
        amountCents,
        executionId: id,
        key: `${id}:${+at}`,
      });
    } catch (e) {
      if (noAccess(e)) throw e;
      logKind("refund in Shopify", e);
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
      logKind("refund in Shopify", e);
      return noAccess(e) ? "in_doubt" : "later";
    });
    if (found === "under_way") found = "later";
    if (found === "later" && !lastTry) throw later();
    if (found === "later" || found === "other") found = "in_doubt";
    if (found !== "done" && found !== "in_doubt") return found;
    const state = found;
    // It writes the refund down with its case. The next copy does if this fails.
    if (state === "done") await tryCopy(workspaceId, p.caseId);
    return work(async (tx) => {
      if ((await locked(tx, c)).state !== "pending") return "again";
      await end(tx, c, state);
      return state;
    });
  }
}
