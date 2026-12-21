import { randomUUID } from "node:crypto";
import { and, desc, eq, isNotNull, max, sql } from "drizzle-orm";
import { z } from "zod";
import { addEvent } from "@/agent/cases";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import type { Tx } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  proposals,
  shopOrders,
  shopShipments,
} from "@/db/schema";
import {
  checkProposal,
  hashProposal,
  Proposal,
  saveProposal,
  settledLines,
} from "@/shop/actions";

/** The parts of an order a person's answer rests on. */
export type Facts = {
  status: string;
  refundedCents: number;
  settled: Record<string, number>;
  deliveredOn: string | null;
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
  return {
    status: order.status,
    refundedCents: order.refundedCents,
    settled: Object.fromEntries(await settledLines(tx, order.id)),
    deliveredOn: shipped?.at?.toISOString().slice(0, 10) ?? null,
  };
}

/** Puts a question to a person and parks the case until they answer. */
export async function openAsk(
  tx: Tx,
  a: {
    caseId: string;
    proposalId: string | null;
    rule: string;
    question: string;
    found: string[];
    wouldDo: string;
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
  const id = `ask_${randomUUID()}`;
  await tx.insert(asks).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    id,
    ...a,
    facts,
  });
  await tx
    .update(cases)
    .set({ state: "waiting" })
    .where(eq(cases.id, a.caseId));
  return { id };
}

export const Choice = z.discriminatedUnion("choice", [
  z.object({ choice: z.literal("approve"), proposalHash: z.string() }),
  z.object({
    choice: z.literal("change"),
    proposal: Proposal,
    seenHash: z.string(),
  }),
  z.object({ choice: z.literal("decline"), reason: z.string() }),
  z.object({ choice: z.literal("take_over") }),
]);
export type Choice = z.infer<typeof Choice>;

export type DecideResult =
  | { ok: true }
  | { ok: false; why: "answered"; by: string; at: Date }
  | { ok: false; why: "stale"; proposalHash: string }
  | { ok: false; why: "facts_changed"; changes: string[] }
  | { ok: false; why: "refused"; problem: string };

const refused = (problem: string) => ({
  ok: false as const,
  why: "refused" as const,
  problem,
});
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;

/** What changed between two looks at an order, in words. */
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
    if (ask.facts && original?.orderNumber != null) {
      const changes = differences(
        ask.facts as Facts,
        await factsOf(tx, original.orderNumber),
      );
      if (changes.length) return { ok: false, why: "facts_changed", changes };
    }
    if (c.choice === "approve") {
      if (!original)
        return refused("Nothing was proposed, so there is nothing to approve.");
      const check = await checkProposal(tx, ask.caseId, original, "waiting");
      if (!check.ok) return refused(check.problem);
      chosen = original;
    } else {
      const check = await checkProposal(tx, ask.caseId, c.proposal, "waiting");
      if (!check.ok) return refused(check.problem);
      if (original && hashProposal(c.proposal) === original.hash)
        return refused("That is the same as what was proposed: approve it.");
      chosen = await saveProposal(tx, ask.caseId, c.proposal, member.userId);
    }
  }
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
  // In the case's history too, so a resumed run hears the answer. The case
  // row is locked, so nothing else numbers an event meanwhile.
  const [{ last }] = await tx
    .select({ last: max(caseEvents.seq) })
    .from(caseEvents)
    .where(eq(caseEvents.caseId, ask.caseId));
  await addEvent(tx, ask.caseId, {
    seq: (last ?? 0) + 1,
    kind: "decision",
    data: { askId, choice: c.choice, proposalId: chosen?.id ?? null, reason },
  });
  await tx
    .update(cases)
    .set({ state: c.choice === "take_over" ? "taken_over" : "working" })
    .where(eq(cases.id, ask.caseId));
  return { ok: true };
}
