import { randomUUID } from "node:crypto";
import { and, count, desc, eq, inArray, max, min, sql, sum } from "drizzle-orm";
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
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
  stores,
} from "@/db/schema";
import { guestLimits } from "@/guest/limits";
import { actionNouns, moment, moneyInText } from "@/lib/format";
import type { OpenQuestion } from "@/memory/questions";
import { stopAnswersFrom } from "@/memory/save";
import {
  checkProposal,
  forPeople,
  hashProposal,
  Proposal,
  saveProposal,
  settledByOrder,
} from "@/shop/actions";
import { doneByHand } from "@/shop/by-hand";
import {
  isShown,
  KEY_LASTS,
  type Seen,
  type Sent,
  sentElsewhere,
  sentOf,
  settleOn,
  unsettled,
} from "@/shop/sent";
import { siteStopped } from "@/shop/site-stop";
import { currencyOf, storeOf } from "@/shop/store";
import { type Misfit, misfitWords, NOT_SHOWN } from "@/shopify/order";
import { byHand } from "./by-hand";
import { typed } from "./limits";

/** The parts of an order a person's answer rests on. A browser sends them back. */
export const Facts = z.object({
  status: z.string().max(20),
  refundedCents: z.int(),
  settled: z
    .record(z.string().max(80), z.int())
    .refine((s) => Object.keys(s).length <= 200),
  deliveredOn: z.string().max(10).nullable(),
  storeCreditCents: z.int(),
  /** Not in what was stored, or what a page was opened with, before it was counted. */
  returnLabels: z.int().optional(),
  /** Why it does not fit, and whether Shopify shows it no more. Nor were these. */
  misfit: z.array(z.string().max(40)).max(40).optional(),
  hidden: z.boolean().optional(),
  /** Which order these are of, where the draft rests on one and names none. */
  orderNumber: z.int().optional(),
});
export type Facts = z.infer<typeof Facts>;

/** The facts of several orders, by order id, in one query for each kind. */
export async function factsByOrder(
  tx: Tx,
  orders: Pick<
    typeof shopOrders.$inferSelect,
    "id" | "status" | "refundedCents" | "misfit" | "hidden"
  >[],
): Promise<Map<string, Facts>> {
  const ids = orders.map((o) => o.id);
  const shipped = await tx
    .select({
      orderId: shopShipments.orderId,
      at: min(shopShipments.deliveredAt),
    })
    .from(shopShipments)
    .where(inArray(shopShipments.orderId, ids))
    .groupBy(shopShipments.orderId);
  const kept = await tx
    .select({
      orderId: shopActions.orderId,
      kind: shopActions.kind,
      cents: sum(shopActions.amountCents).mapWith(Number),
      times: count(),
    })
    .from(shopActions)
    .where(
      and(
        inArray(shopActions.orderId, ids),
        inArray(shopActions.kind, [
          "store_credit",
          "return_label",
          "cancel_order",
        ]),
      ),
    )
    .groupBy(shopActions.orderId, shopActions.kind);
  const of = (
    id: string,
    kind: "store_credit" | "return_label" | "cancel_order",
  ) => kept.find((k) => k.orderId === id && k.kind === kind);
  const settled = await settledByOrder(tx, ids);
  return new Map(
    orders.map(({ id, status, refundedCents, misfit, hidden }) => [
      id,
      {
        // What a case cancelled is, also before Shopify's list of orders shows it.
        status: of(id, "cancel_order") ? "cancelled" : status,
        refundedCents,
        settled: Object.fromEntries(settled.get(id) ?? []),
        deliveredOn:
          shipped
            .find((s) => s.orderId === id)
            ?.at?.toISOString()
            .slice(0, 10) ?? null,
        storeCreditCents: of(id, "store_credit")?.cents ?? 0,
        returnLabels: of(id, "return_label")?.times ?? 0,
        misfit: misfit ?? [],
        hidden,
      },
    ]),
  );
}

/**
 * The facts of an order as this case sees it: in a store, one that is not of
 * the case's customer, or no longer, is one that Shopify does not show for them.
 */
export async function factsOf(
  tx: Tx,
  caseId: string,
  orderNumber: number,
): Promise<Facts> {
  const [order] = await tx
    .select({
      id: shopOrders.id,
      status: shopOrders.status,
      refundedCents: shopOrders.refundedCents,
      misfit: shopOrders.misfit,
      hidden: sql<boolean>`${shopOrders.hidden} or (exists (select 1 from ${stores}) and ${shopOrders.customerId} is distinct from ${cases.customerId})`,
    })
    .from(shopOrders)
    .leftJoin(cases, eq(cases.id, caseId))
    .where(eq(shopOrders.number, orderNumber));
  const facts = order && (await factsByOrder(tx, [order])).get(order.id);
  if (!facts) throw new Error(`factsOf: no order ${orderNumber}`);
  return facts;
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
    restsOn = null,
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
    /** The order that a draft rests on which names none itself. */
    restsOn?: number | null;
  },
): Promise<{ id: string }> {
  // A draft can name an order the shop does not have. A person must be asked
  // about it all the same, and there are no facts to keep.
  const [order] = a.proposalId
    ? await tx
        .select({ number: shopOrders.number })
        .from(proposals)
        .innerJoin(
          shopOrders,
          and(
            eq(shopOrders.workspaceId, proposals.workspaceId),
            eq(shopOrders.number, proposals.orderNumber),
          ),
        )
        .where(eq(proposals.id, a.proposalId))
    : [];
  const facts = order
    ? await factsOf(tx, a.caseId, order.number)
    : restsOn === null
      ? null
      : { ...(await factsOf(tx, a.caseId, restsOn)), orderNumber: restsOn };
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
    /** How the chosen order looked, where a person chose it themselves. */
    facts: Facts.nullish(),
  }),
  z.object({
    choice: z.literal("decline"),
    reason: z.string().max(typed.reason),
  }),
  /** Where it is asked whether something went out: it didn't. */
  z.object({ choice: z.literal("take_over") }),
  z.object({ choice: z.literal("went_out") }),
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
      /** It was their word that something is done in Shopify. */
      saidDone?: true;
    }
  | { ok: false; why: "stale"; proposalHash: string }
  | { ok: false; why: "facts_changed"; changes: string[] }
  /**
   * The order is not as this person saw it when they chose it. The question
   * itself stands, so unlike `facts_changed` nothing asks it again.
   */
  | { ok: false; why: "order_changed"; changes: string[]; facts: Facts }
  /** It is said that it didn't go out, and Shopify shows it. */
  | { ok: false; why: "shown"; problem: string }
  | { ok: false; why: "refused"; problem: string };

/** The rules of the questions that are asked because Shopify could not be. */
const NOT_COPIED = ["store_gone", "shopify_down"];
/**
 * Whether it may be that Shopify was never asked about whoever wrote this case of
 * a store, now that a question with this rule is asked. A customer who wrote
 * before is known from the start, so only a copy since the case opened counts.
 * And a run can break before it makes one.
 */
export async function neverCopied(tx: Tx, caseId: string, rule: string) {
  const [c] = await tx
    .select({
      copied: sql<
        boolean | null
      >`${shopCustomers.copiedAt} >= ${cases.createdAt}`,
    })
    .from(cases)
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .where(eq(cases.id, caseId));
  if (c?.copied) return false;
  const before = [...NOT_COPIED, "broken"];
  return (
    before.includes(rule) ||
    (await tx.$count(
      asks,
      and(eq(asks.caseId, caseId), inArray(asks.rule, before)),
    )) > 0
  );
}
/** Whether what Shopify shows is not known now, though it may have been before. */
export const ordersUnknown = async (tx: Tx, caseId: string, rule: string) =>
  NOT_COPIED.includes(rule) || (await neverCopied(tx, caseId, rule));

/**
 * What is asked when there is no more recording, no model, or no order that one
 * may be asked about. Not `shopify_down`, `site_stopped`, `ai_stopped` or
 * `no_allowance`: those pass, and then the crew can go on.
 */
const nobodyReads = [
  "recording_over",
  "model_unavailable",
  "does_not_fit",
  "store_gone",
  "unseen_order",
];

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

/** What a person reads who approves in a store while the site is stopped. */
export const STOPPED =
  "Shepley is stopped for all shops right now, so nothing was decided. Try again later.";
const refused = (problem: string) => ({
  ok: false as const,
  why: "refused" as const,
  problem,
});

/** How it is told that this much was refunded since. */
export const moreRefunded = (money: string) => `${money} more was refunded.`;

/**
 * What changed on the proposal's order since the ask stored its facts, in words.
 * Where the proposal names none, it is the order that the facts are of.
 */
export async function changedSince(
  tx: Tx,
  caseId: string,
  facts: unknown,
  orderNumber: number | null,
): Promise<string[]> {
  const before = facts as Facts | null | undefined;
  const number = orderNumber ?? before?.orderNumber;
  if (!before || number == null) return [];
  return differences(tx, before, await factsOf(tx, caseId, number), number);
}

async function differences(
  tx: Tx,
  before: Facts,
  now: Facts,
  orderNumber: number,
): Promise<string[]> {
  const changes: string[] = [];
  // Asked for where an amount is said alone: a page looks every few seconds.
  const amount = async (cents: number) =>
    moneyInText(cents, await currencyOf(tx));
  if (now.status !== before.status)
    changes.push(`The order went from ${before.status} to ${now.status}.`);
  const more = now.refundedCents - before.refundedCents;
  if (more > 0) changes.push(moreRefunded(await amount(more)));
  else if (more < 0)
    changes.push(
      `The refunded total went from ${await amount(before.refundedCents)} to ${await amount(now.refundedCents)}.`,
    );
  const lines = Object.keys({ ...before.settled, ...now.settled }).filter(
    (id) => (now.settled[id] ?? 0) !== (before.settled[id] ?? 0),
  );
  const names = lines.length
    ? await tx
        .select({ id: shopOrderLines.id, name: shopProducts.name })
        .from(shopOrderLines)
        .innerJoin(
          shopProducts,
          and(
            eq(shopProducts.workspaceId, shopOrderLines.workspaceId),
            eq(shopProducts.id, shopOrderLines.productId),
          ),
        )
        .where(inArray(shopOrderLines.id, lines))
    : [];
  for (const id of lines) {
    const n = (now.settled[id] ?? 0) - (before.settled[id] ?? 0);
    const name = names.find((l) => l.id === id)?.name ?? "an item";
    changes.push(
      `${Math.abs(n)} ${n > 0 ? "more" : "fewer"} of ${name} was refunded or replaced.`,
    );
  }
  // Asks stored before store credit was a fact have none to compare.
  const credit =
    now.storeCreditCents - (before.storeCreditCents ?? now.storeCreditCents);
  if (credit > 0)
    changes.push(`${await amount(credit)} in store credit was given.`);
  else if (credit < 0)
    changes.push(
      `The store credit went from ${await amount(before.storeCreditCents)} to ${await amount(now.storeCreditCents)}.`,
    );
  // Nor do those from before return labels were one.
  const labels = before.returnLabels ?? now.returnLabels;
  if (now.returnLabels !== labels)
    changes.push(
      `The number of return labels sent went from ${labels} to ${now.returnLabels}.`,
    );
  if (now.deliveredOn !== before.deliveredOn)
    changes.push(
      `The delivery date went from ${before.deliveredOn ?? "none"} to ${now.deliveredOn ?? "none"}.`,
    );
  const [was, is] = [before.misfit ?? now.misfit ?? [], now.misfit ?? []];
  const wentAway = was.some((m) => !is.includes(m));
  if (wentAway) changes.push("What was in the way on this order is gone.");
  // After that line, what still stands in the way has to be said again.
  for (const m of wentAway ? is : is.filter((m) => !was.includes(m)))
    changes.push(misfitWords[m as Misfit](orderNumber));
  if (now.hidden && before.hidden === false) changes.push(NOT_SHOWN);
  return changes;
}

/** What keeps Shepley itself from working on an order, in sentences. */
export const inTheWay = (order: number, { misfit, hidden }: Facts) => [
  ...(misfit ?? []).map((m) => misfitWords[m as Misfit](order)),
  ...(hidden ? [NOT_SHOWN] : []),
];

/** Whether staff of a connected store do this there with their own hands. */
const byStaffOf = async (tx: Tx, action: Proposal["action"] | undefined) =>
  action !== undefined && doneByHand(action) && (await storeOf(tx)) !== null;

/** Whether a decision was a person's word that something is done in Shopify. */
export async function saidDone(
  tx: Tx,
  d: { proposalId: string | null } | undefined,
): Promise<boolean> {
  if (!d?.proposalId) return false;
  const [p] = await tx
    .select({ action: proposals.action })
    .from(proposals)
    .where(eq(proposals.id, d.proposalId));
  return byStaffOf(tx, p?.action);
}

/**
 * Why "It didn't" cannot be true, or not yet. Money that is on its way arrives
 * later, so that is refused for as long as Shopify shows it. What is there without
 * its money can be a moment from getting it, or never get it: after a day it is up
 * to the person.
 */
function itDid({ p, age, sentAt }: Sent, seen: Seen, shown: boolean) {
  const noun = actionNouns[p.action];
  if (shown)
    return {
      ok: false as const,
      why: "shown" as const,
      problem: `Shopify shows this ${noun} now.`,
    };
  if (seen === "under_way")
    return refused(
      `Shopify shows this ${noun} now, with its money still on the way.`,
    );
  if (seen === "unfinished" && age < KEY_LASTS)
    return refused(
      // A minute more, as the time is shown without its seconds.
      `Shopify shows something of this ${noun} now, and may still be at it. You can say that it didn't go out from ${moment(new Date(+(sentAt ?? 0) + KEY_LASTS + 60_000))} on.`,
    );
  return null;
}

/** The latest question about a case. An older one was put again. */
async function newestAsk(tx: Tx, caseId: string): Promise<string | undefined> {
  const [newest] = await tx
    .select({ id: asks.id })
    .from(asks)
    .where(eq(asks.caseId, caseId))
    .orderBy(desc(asks.createdAt))
    .limit(1);
  return newest?.id;
}

/**
 * Stores a person's answer to an ask. The first answer wins: the case row is
 * the lock, so a second answer waits, then learns who answered first. An
 * approval passes over the gate's rules but never over checkProposal. Where
 * staff of a store say that they did it in Shopify themselves, that has changed
 * the order, so it is not compared, and only the impossible is refused.
 * A refund or a cancellation is refused while another case of its order has one of
 * which nobody knows yet whether it went out.
 * Once something was sent and nobody knows what became of it, the one answer is
 * whether it went out. It sends nothing, so no stop holds it, and it names no
 * proposal, or it would count as an approval of one.
 */
export async function decide(
  tx: Tx,
  member: Member,
  askId: string,
  c: Choice,
  /** What Shopify showed right before this, where something was sent. */
  seen?: Seen,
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
      ...((await saidDone(tx, earlier)) && { saidDone: true as const }),
    };
  if (found.state !== "waiting")
    return refused(`This case is already ${found.state}.`);
  if ((await newestAsk(tx, ask.caseId)) !== askId)
    return refused(
      "This question was put again, with newer facts. Answer that one.",
    );

  const sent = await sentOf(tx, ask.caseId);
  const open = unsettled(sent) ? sent : null;
  const inDoubt = ask.rule === "in_doubt";
  if (c.choice === "went_out" && !(inDoubt && open))
    return refused("Nobody asks whether something went out here.");
  if (c.choice !== "went_out" && c.choice !== "take_over" && (inDoubt || open))
    return refused(
      "Something may have gone out for this case. Say first whether it did.",
    );
  let shown: Seen | null = null;
  if (inDoubt && open) {
    if (!seen) throw new Error("decide: look in Shopify first");
    // A copy can have found it since that look.
    shown = open.written && !isShown(seen) ? "done" : seen;
    const no = c.choice === "take_over" && itDid(open, shown, isShown(shown));
    if (no) return no;
  }

  const [original] = ask.proposalId
    ? await tx.select().from(proposals).where(eq(proposals.id, ask.proposalId))
    : [];
  let chosen: { id: string; hash: string } | null = null;
  // The order as it was compared here, for the executor to compare once more.
  let orderWas: unknown = null;

  if (c.choice === "approve" || c.choice === "change") {
    const store = await storeOf(tx);
    const p = c.choice === "approve" ? original : c.proposal;
    const byStaff = await byStaffOf(tx, p?.action);
    // Nothing leaves Shepley when staff did it, so the stop does not hold that.
    if (store && !byStaff && (await siteStopped(tx))) return refused(STOPPED);
    const seen = c.choice === "approve" ? c.proposalHash : c.seenHash;
    if (original && seen !== original.hash)
      return { ok: false, why: "stale", proposalHash: original.hash };
    // It would only wait, and then be asked again. The executor looks once more.
    if (store && !byStaff && p && p.action !== "reply_only") {
      const others = await sentElsewhere(tx, ask.caseId, [p.orderNumber ?? 0]);
      const open = others.find((o) => o.open);
      if (open) return refused(`${open.says} So nothing was decided.`);
    }
    const changes = byStaff
      ? []
      : await changedSince(
          tx,
          ask.caseId,
          ask.facts,
          original?.orderNumber ?? null,
        );
    if (changes.length) return { ok: false, why: "facts_changed", changes };
    if (!p)
      return refused("Nothing was proposed, so there is nothing to approve.");
    const check = await checkProposal(tx, ask.caseId, p, "waiting", true);
    if (!check.ok) return refused((await forPeople(tx, [check.problem]))[0]);
    if (c.choice === "approve") {
      chosen = original;
      orderWas = ask.facts;
    } else {
      // The check looks no further at a reply. Where only people chose, the
      // order would be shown as this case's own, and it may be someone else's.
      const { action, orderNumber } = c.proposal;
      if (orderNumber !== null && (!original || (await byHand(tx, original)))) {
        if (action === "reply_only")
          return refused("A reply changes no order, so it names none.");
        if (!c.facts)
          return refused(
            "Choose the order again, so it is clear what you saw.",
          );
        // The check locked the order, so nothing changes it until this is stored.
        const facts = await factsOf(tx, ask.caseId, orderNumber);
        const changes = byStaff
          ? []
          : await differences(tx, c.facts, facts, orderNumber);
        if (changes.length)
          return { ok: false, why: "order_changed", changes, facts };
        orderWas = c.facts;
      } else if (orderNumber !== null && action !== "reply_only")
        // The ask knows only the order of its draft. The check locked this one.
        orderWas =
          orderNumber === original?.orderNumber
            ? ask.facts
            : await factsOf(tx, ask.caseId, orderNumber);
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
    // Never sent to a model: it hears the choice and the reason alone.
    ...(chosen && { facts: orderWas }),
    // Whose word it rests on is told later, also once the reason is deleted.
    ...(shown && { shown: isShown(shown) ? "done" : shown }),
  });
  // Said to have gone out, that closes the case as well.
  if (shown && open) await settleOn(tx, open, c.choice === "went_out", shown);
  if (c.choice !== "went_out")
    await tx
      .update(cases)
      .set({ state: c.choice === "take_over" ? "taken_over" : "working" })
      .where(eq(cases.id, ask.caseId));
  return { ok: true };
}

/**
 * How the order was when its action was allowed: as kept with a person's
 * approval on this ask, null if it was not, or without an ask as the gate saw it.
 */
export async function factsAllowed(
  tx: Tx,
  caseId: string,
  askId: string | null,
  byGate: Facts | null,
): Promise<Facts | null> {
  if (!askId) return byGate;
  const [found] = await tx
    .select({ facts: sql<Facts | null>`${caseEvents.data}->'facts'` })
    .from(caseEvents)
    .where(
      and(
        eq(caseEvents.caseId, caseId),
        eq(caseEvents.kind, "decision"),
        sql`${caseEvents.data}->>'askId' = ${askId}`,
      ),
    );
  return found?.facts ?? null;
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
 * lands first and nothing goes out, or the claim does and it is too late. In a
 * store it has only started once `sent_at` is there, under that lock as well.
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
    .select({ state: executions.state, sentAt: executions.sentAt })
    .from(executions)
    .where(eq(executions.proposalId, approved.proposalId))
    .limit(1);
  const unsent =
    claimed?.state === "pending" &&
    !claimed.sentAt &&
    (await storeOf(tx)) !== null;
  // One that did not go out may be approved again, and stopped again. But once
  // it was asked about anew, it is the newer answer that sends it or not.
  if (
    claimed &&
    ((!unsent && !["refused", "undone"].includes(claimed.state)) ||
      (await newestAsk(tx, approved.caseId)) !== askId)
  )
    return "too_late";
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
