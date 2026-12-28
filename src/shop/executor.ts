import { randomUUID } from "node:crypto";
import { and, eq, gt, inArray, sql } from "drizzle-orm";
import { wasUndone } from "@/agent/cases";
import { changedSince, type Facts, factsAllowed } from "@/asks/asks";
import { type Tx, withWorkspace } from "@/db/client";
import {
  cases,
  decisions,
  executions,
  proposals,
  workspaceSettings,
} from "@/db/schema";
import { atVolume, movesMoney } from "@/gate/gate";
import { currentLimits } from "@/gate/limits";
import { examine, type StoredProposal } from "./actions";
import { type Provider, sampleShopProvider } from "./provider";
import { siteStopped } from "./site-stop";
import { storeOf } from "./store";

type Outcome =
  | "done"
  | "in_doubt"
  | "refused"
  /** The order was no longer as it was when the action was allowed. */
  | "changed"
  | "paused"
  /** The owner of the site has stopped every real shop. */
  | "stopped"
  | "undone";
type State = (typeof executions.$inferSelect)["state"];
/** A row is "undone" only where the order had changed: a person's undo leaves none. */
const outcome = (state: State): Outcome => {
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
 * In a real shop nothing goes out but a reply, and none without a person's
 * approval of this very one: whoever calls this, the rest is refused. There a
 * reply is held against its order too, as the shop's staff can change it.
 * Nor is anything of one claimed while the owner of the site has stopped them
 * all. What has ended is still told as it ended.
 * Throws when the action surely did not happen, so the caller may try again.
 */
export async function execute(
  workspaceId: string,
  proposalId: string,
  provider: Provider = sampleShopProvider,
  askId: string | null = null,
  facts: Facts | null = null,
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
    const stopped = store && (await siteStopped(tx));
    // ponytail: nothing here can act in Shopify yet, and to act on the copy
    // would tell a customer of money that never moved. Phase 7c brings a
    // provider for Shopify, and then the first half of this goes.
    if (
      store &&
      !stopped &&
      (p.action !== "reply_only" || !(await approvedOn(tx, askId, proposalId)))
    )
      return "refused";
    const [mine] = await tx
      .select({ id: executions.id, state: executions.state })
      .from(executions)
      .where(eq(executions.proposalId, proposalId));
    const again =
      mine && askId ? await approvedSince(tx, mine.id, askId) : false;
    if (mine && mine.state !== "pending" && !again) return outcome(mine.state);
    if (askId && (await wasUndone(tx, p.caseId, askId))) return "undone";
    // Before anything is stored, so the same proposal can go out later.
    if (stopped) return "stopped";
    const [settings] = await tx
      .select({ paused: workspaceSettings.paused })
      .from(workspaceSettings);
    if (settings?.paused) return "paused";
    if (mine && !again) return { p, id: mine.id, fresh: false, store };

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
      return { p, id: mine.id, fresh: false, store };
    }
    const id = `exe_${randomUUID()}`;
    await tx.insert(executions).values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      id,
      proposalId,
      state: "pending",
    });
    return { p, id, fresh: true, store };
  });
  if (typeof claim === "string") return claim;

  const { p, id, fresh, store } = claim;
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
      // This locks the order, so what is compared next stays as it is. For a
      // reply it locks the case alone, and no copy for this case gets past that.
      const checked = await examine(tx, p.caseId, stored);
      const seen = await factsAllowed(tx, p.caseId, askId, facts);
      const changed =
        (store || p.action !== "reply_only") &&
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
        // ponytail: this trusts a lookup that finds nothing. With a provider
        // outside this database, what an earlier attempt sent may still be on
        // its way, and then what a person chooses instead goes out beside it,
        // under a key of its own. The sample shop is in here, so it cannot
        // happen there. The way out for such a provider: when it cannot be
        // sure about a row an earlier attempt left pending, answer in_doubt.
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
