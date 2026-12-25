import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, max, sql, sum } from "drizzle-orm";
import { z } from "zod";
import { addEvent, wasUndone } from "@/agent/cases";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import type { Tx } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopOrders,
  shopShipments,
} from "@/db/schema";
import { guestLimits } from "@/guest/limits";
import type { OpenQuestion } from "@/memory/questions";
import { stopAnswersFrom } from "@/memory/save";
import {
  checkProposal,
  hashProposal,
  Proposal,
  saveProposal,
  settledLines,
} from "@/shop/actions";
import { byHand } from "./by-hand";
import { typed } from "./limits";

/** The parts of an order a person's answer rests on. */
export type Facts = {
  status: string;
  refundedCents: number;
  settled: Record<string, number>;
  deliveredOn: string | null;
  storeCreditCents: number;
};

export async function factsOf(tx: Tx, orderNumber: number): Promise<Facts> {
  const [order] = await tx
    .select()
    .from(shopOrders)
    .where(eq(shopOrders.number, orderNumber));
  if (!order) throw new Error(`factsOf: no order ${orderNumber}`);
  const [shipped] = await tx
    .select({ at: shopShipments.deliveredAt })
    .from(shopShipments)
    .where(
      and(
        eq(shopShipments.orderId, order.id),
        isNotNull(shopShipments.deliveredAt),
      ),
    );
  const [credit] = await tx
    .select({ cents: sum(shopActions.amountCents).mapWith(Number) })
    .from(shopActions)
    .where(
      and(
        eq(shopActions.orderId, order.id),
        eq(shopActions.kind, "store_credit"),
      ),
    );
  return {
    status: order.status,
    refundedCents: order.refundedCents,
    settled: Object.fromEntries(await settledLines(tx, order.id)),
    deliveredOn: shipped?.at?.toISOString().slice(0, 10) ?? null,
    storeCreditCents: credit?.cents ?? 0,
  };
}

/**
 * Puts a question to a person and parks the case until they answer. A durable
 * run names the ask itself, so a retried step finds it already there and
 * leaves the case as it is now.
 */
export async function openAsk(
  tx: Tx,
  {
    id = `ask_${randomUUID()}`,
    ...a
  }: {
    id?: string;
    caseId: string;
    proposalId: string | null;
    rule: string;
    question: string;
    found: string[];
    wouldDo: string;
    /** From the gate: the judgement questions the draft leaves open. */
    open?: OpenQuestion[];
  },
): Promise<{ id: string }> {
  const [proposal] = a.proposalId
    ? await tx
        .select({ orderNumber: proposals.orderNumber })
        .from(proposals)
        .where(eq(proposals.id, a.proposalId))
    : [];
  const facts =
    proposal?.orderNumber != null
      ? await factsOf(tx, proposal.orderNumber)
      : null;
  const made = await tx
    .insert(asks)
    .values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      id,
      ...a,
      facts,
    })
    .onConflictDoNothing()
    .returning({ id: asks.id });
  if (made.length)
    await tx
      .update(cases)
      .set({ state: "waiting" })
      .where(eq(cases.id, a.caseId));
  return { id };
}

// How much may be sent. Not in Proposal, which is part of the crew's version.
const Changed = Proposal.extend({
  reply: z.string().max(typed.reply),
  clauses: z.array(z.string().max(20)).max(20),
});

export const Choice = z.discriminatedUnion("choice", [
  z.object({ choice: z.literal("approve"), proposalHash: z.string() }),
  z.object({
    choice: z.literal("change"),
    proposal: Changed,
    seenHash: z.string(),
  }),
  z.object({
    choice: z.literal("decline"),
    reason: z.string().max(typed.reason),
  }),
  z.object({ choice: z.literal("take_over") }),
]);
export type Choice = z.infer<typeof Choice>;

export type DecideResult =
  | { ok: true }
  | {
      ok: false;
      why: "answered";
      choice: Choice["choice"];
      by: string;
      at: Date;
    }
  | { ok: false; why: "stale"; proposalHash: string }
  | { ok: false; why: "facts_changed"; changes: string[] }
  | { ok: false; why: "refused"; problem: string };

/** What is asked when there is no more recording, or no model. */
const nobodyReads = ["recording_over", "model_unavailable"];

/**
 * Whether a case has come to such a question. From then on an answer or a no
 * would only lead back to it, round and round, also on a later ask of the case.
 * So the screen offers neither and `decide` refuses both: a person finishes the
 * case or takes it over.
 */
export const onlyAPerson = async (tx: Tx, caseId: string): Promise<boolean> =>
  (await tx.$count(
    asks,
    and(eq(asks.caseId, caseId), inArray(asks.rule, nobodyReads)),
  )) > 0;

const refused = (problem: string) => ({
  ok: false as const,
  why: "refused" as const,
  problem,
});
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** What changed on the proposal's order since the ask stored its facts, in words. */
export async function changedSince(
  tx: Tx,
  facts: unknown,
  orderNumber: number | null,
): Promise<string[]> {
  if (!facts || orderNumber == null) return [];
  return differences(facts as Facts, await factsOf(tx, orderNumber));
}

function differences(before: Facts, now: Facts): string[] {
  const changes: string[] = [];
  if (now.status !== before.status)
    changes.push(`The order went from ${before.status} to ${now.status}.`);
  const more = now.refundedCents - before.refundedCents;
  if (more > 0) changes.push(`${dollars(more)} more was refunded.`);
  else if (more < 0)
    changes.push(
      `The refunded total went from ${dollars(before.refundedCents)} to ${dollars(now.refundedCents)}.`,
    );
  for (const line of new Set([
    ...Object.keys(before.settled),
    ...Object.keys(now.settled),
  ])) {
    const n = (now.settled[line] ?? 0) - (before.settled[line] ?? 0);
    if (n) changes.push(`${n} more of ${line} was refunded or replaced.`);
  }
  // Asks stored before store credit was a fact have none to compare.
  const credit =
    now.storeCreditCents - (before.storeCreditCents ?? now.storeCreditCents);
  if (credit > 0) changes.push(`${dollars(credit)} in store credit was given.`);
  if (now.deliveredOn !== before.deliveredOn)
    changes.push(
      `The delivery date went from ${before.deliveredOn ?? "none"} to ${now.deliveredOn ?? "none"}.`,
    );
  return changes;
}

/**
 * Stores a person's answer to an ask. The first answer wins: the case row is
 * the lock, so a second answer waits, then learns who answered first. An
 * approval passes over the gate's rules but never over checkProposal.
 */
export async function decide(
  tx: Tx,
  member: Member,
  askId: string,
  c: Choice,
): Promise<DecideResult | "not_found" | "forbidden"> {
  if (!hasRole(member.role, "approver")) return "forbidden";
  const [ask] = await tx.select().from(asks).where(eq(asks.id, askId));
  if (!ask) return "not_found";
  const [found] = await tx
    .select({ state: cases.state })
    .from(cases)
    .where(eq(cases.id, ask.caseId))
    .for("update");

  const [earlier] = await tx
    .select()
    .from(decisions)
    .where(eq(decisions.askId, askId));
  if (earlier)
    return {
      ok: false,
      why: "answered",
      choice: earlier.choice,
      by: earlier.userId,
      at: earlier.createdAt,
    };
  if (found.state !== "waiting")
    return refused(`This case is already ${found.state}.`);
  const [newest] = await tx
    .select({ id: asks.id })
    .from(asks)
    .where(eq(asks.caseId, ask.caseId))
    .orderBy(desc(asks.createdAt))
    .limit(1);
  if (newest.id !== askId)
    return refused(
      "This question was put again, with newer facts. Answer that one.",
    );

  const [original] = ask.proposalId
    ? await tx.select().from(proposals).where(eq(proposals.id, ask.proposalId))
    : [];
  let chosen: { id: string; hash: string } | null = null;

  if (c.choice === "approve" || c.choice === "change") {
    const seen = c.choice === "approve" ? c.proposalHash : c.seenHash;
    if (original && seen !== original.hash)
      return { ok: false, why: "stale", proposalHash: original.hash };
    const changes = await changedSince(
      tx,
      ask.facts,
      original?.orderNumber ?? null,
    );
    if (changes.length) return { ok: false, why: "facts_changed", changes };
    if (c.choice === "approve") {
      if (!original)
        return refused("Nothing was proposed, so there is nothing to approve.");
      const check = await checkProposal(tx, ask.caseId, original, "waiting");
      if (!check.ok) return refused(check.problem);
      chosen = original;
    } else {
      const check = await checkProposal(tx, ask.caseId, c.proposal, "waiting");
      if (!check.ok) return refused(check.problem);
      // The check looks no further at a reply. Where only people chose, the
      // order would be shown as this case's own, and it may be someone else's.
      if (
        c.proposal.action === "reply_only" &&
        c.proposal.orderNumber !== null &&
        (!original || (await byHand(tx, original)))
      )
        return refused("A reply changes no order, so it names none.");
      if (original && hashProposal(c.proposal) === original.hash)
        return refused("That is the same as what was proposed: approve it.");
      chosen = await saveProposal(tx, ask.caseId, c.proposal, member.userId);
    }
  }
  if (c.choice === "decline" && (await onlyAPerson(tx, ask.caseId)))
    return refused("Nothing can carry this on, so a person finishes it.");
  const reason = c.choice === "decline" ? c.reason.trim() : null;
  if (c.choice === "decline" && !reason)
    return refused("Say why, so the agent can try again.");

  await tx.insert(decisions).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    askId,
    choice: c.choice,
    proposalId: chosen?.id ?? null,
    proposalHash: chosen?.hash ?? null,
    reason,
    userId: member.userId,
  });
  // In the case's history too, so a resumed run hears the answer.
  await addLockedEvent(tx, ask.caseId, "decision", {
    askId,
    choice: c.choice,
    proposalId: chosen?.id ?? null,
    reason,
  });
  await tx
    .update(cases)
    .set({ state: c.choice === "take_over" ? "taken_over" : "working" })
    .where(eq(cases.id, ask.caseId));
  return { ok: true };
}

/** Adds an event while the case row is locked, so nothing else numbers one meanwhile. */
async function addLockedEvent(
  tx: Tx,
  caseId: string,
  kind: "decision" | "undo",
  data: Record<string, unknown>,
) {
  const [{ last }] = await tx
    .select({ last: max(caseEvents.seq) })
    .from(caseEvents)
    .where(eq(caseEvents.caseId, caseId));
  await addEvent(tx, caseId, { seq: (last ?? 0) + 1, kind, data });
}

/**
 * Stops what a person approved on an ask, unless it has started to go out.
 * The executor claims an action under the same case lock, so either the undo
 * lands first and nothing goes out, or the claim does and it is too late.
 */
export async function undoDecision(
  tx: Tx,
  member: Member,
  askId: string,
): Promise<"undone" | "too_late" | "not_found" | "forbidden"> {
  if (!hasRole(member.role, "approver")) return "forbidden";
  const [approved] = await tx
    .select({ proposalId: decisions.proposalId, caseId: asks.caseId })
    .from(decisions)
    .innerJoin(
      asks,
      and(
        eq(asks.workspaceId, decisions.workspaceId),
        eq(asks.id, decisions.askId),
      ),
    )
    .where(
      and(
        eq(decisions.askId, askId),
        inArray(decisions.choice, ["approve", "change"]),
      ),
    );
  if (!approved?.proposalId) return "not_found";
  await tx
    .select({ id: cases.id })
    .from(cases)
    .where(eq(cases.id, approved.caseId))
    .for("update");
  if (await wasUndone(tx, approved.caseId, askId)) return "undone";
  const [claimed] = await tx
    .select({ id: executions.id })
    .from(executions)
    .where(eq(executions.proposalId, approved.proposalId))
    .limit(1);
  if (claimed) return "too_late";
  // Each undo asks again, so a guest could go round for ever. The screen says
  // it cannot be undone from here.
  // ponytail: only the case is locked, so cases undoing at once can pass the
  // limit by a few.
  if (
    member.guest &&
    (await tx.$count(caseEvents, eq(caseEvents.kind, "undo"))) >=
      guestLimits.undos
  )
    return "forbidden";
  await addLockedEvent(tx, approved.caseId, "undo", {
    askId,
    userId: member.userId,
  });
  await stopAnswersFrom(tx, member, askId, approved.caseId);
  return "undone";
}
