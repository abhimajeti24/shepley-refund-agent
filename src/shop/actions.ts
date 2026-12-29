import { createHash, randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import type { Tx } from "@/db/client";
import {
  cases,
  proposals,
  shopActions,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { misfitWords } from "@/shopify/order";
import {
  leftOfLine,
  mostCents,
  notLeft,
  ruledOut,
  takesAmount,
  takesLines,
} from "./left";
import { parseOrderNumber } from "./queries";

export const Proposal = z.object({
  action: z.enum([
    "refund",
    "store_credit",
    "replacement",
    "return_label",
    "cancel_order",
    "reply_only",
  ]),
  orderNumber: z.int().nullable().describe("Null only for reply_only."),
  lines: z
    .array(z.object({ lineId: z.string(), quantity: z.int() }))
    .describe("Empty for cancel_order, store_credit and reply_only."),
  amountCents: z
    .int()
    .nullable()
    .describe("Set for refund, store_credit and cancel_order. Otherwise null."),
  clauses: z
    .array(z.string())
    .describe('The policy clauses this rests on, like "4.1".'),
  reply: z.string().describe("What the customer will read."),
});
export type Proposal = z.infer<typeof Proposal>;

const refunds = alias(shopActions, "refunds");
/**
 * Leaves out what other rows count too. The money of a cancellation in Shopify
 * also stands in the refund that Shopify made with it, and a copy writes that down
 * without a case, as it does what staff refund. So whoever adds up the actions of
 * an order or a shop counts the refund, and whoever asks what a case did finds the
 * cancellation.
 * The copy can fail, and a refund of which one payment failed is never written
 * down. So the cancellation is only left out once the refunds of its order come to
 * all of the order, as they do when every one is there. Where one is missing it is
 * counted, perhaps beside a part of itself: too much makes a person look, too
 * little hides money. In a sample shop no refund comes with it, and what was
 * refunded before is less than all of the order, so it counts.
 */
export const countedOnce = sql`(${shopActions.kind} <> 'cancel_order' or (select coalesce(sum(${refunds.amountCents}), 0) from ${shopActions} as ${refunds} where ${refunds.orderId} = ${shopActions.orderId} and ${refunds.kind} = 'refund') < (select ${shopOrders.totalCents} from ${shopOrders} where ${shopOrders.id} = ${shopActions.orderId}))`;

/**
 * `problem` is what the crew reads. Where that names a line by its number,
 * `said` is the same for a person.
 */
type No = { ok: false; problem: string; said?: string };
type Result = { ok: true } | No;
const no = (problem: string, said?: string): No => ({
  ok: false,
  problem,
  ...(said && { said }),
});
/**
 * What staff say that they do in Shopify themselves. `chosen`: it is no matter
 * what keeps Shepley from working on the order, which can be their own doing by
 * now. `asked`: nor whether it still fits, as they may have done it since it was
 * asked. Only what never fitted is refused then.
 */
export type ByHand = false | "chosen" | "asked";

const productOfLine = and(
  eq(shopProducts.workspaceId, shopOrderLines.workspaceId),
  eq(shopProducts.id, shopOrderLines.productId),
);

/** How many of each line earlier refunds and replacements have settled, by order. */
export async function settledByOrder(tx: Tx, orderIds: string[]) {
  const earlier = await tx
    .select({ orderId: shopActions.orderId, lines: shopActions.lines })
    .from(shopActions)
    .where(
      and(
        inArray(shopActions.orderId, orderIds),
        inArray(shopActions.kind, ["refund", "replacement"]),
      ),
    );
  const all = new Map(orderIds.map((id) => [id, new Map<string, number>()]));
  for (const { orderId, lines } of earlier) {
    const settled = all.get(orderId);
    for (const { lineId, quantity } of lines)
      settled?.set(lineId, (settled.get(lineId) ?? 0) + quantity);
  }
  return all;
}
export const settledLines = async (tx: Tx, orderId: string) =>
  (await settledByOrder(tx, [orderId])).get(orderId) ??
  new Map<string, number>();

export type StoredProposal = Proposal & {
  id: string;
  caseId: string;
  hash: string;
};
type Order = typeof shopOrders.$inferSelect;
export type CaseState = (typeof cases.$inferSelect)["state"];
/** What carrying it out needs, once it is known to be possible. */
export type Checked =
  | { ok: true; order: Order | null; lines: Map<string, number> }
  | No;

/**
 * Refuses what any shop's own system would refuse, and does not judge the
 * policy, so a wrong judgement shows up in the score. Writes nothing.
 */
export async function checkProposal(
  tx: Tx,
  caseId: string,
  proposal: Proposal,
  /** The state the case must be in: waiting while a person decides. */
  expected: CaseState = "working",
  byHand: ByHand = false,
): Promise<Result> {
  const checked = await examine(tx, caseId, proposal, expected, byHand);
  return checked.ok ? { ok: true } : checked;
}

/**
 * checkProposal, plus what carrying it out needs. It locks the case and then
 * the order, always in that order, so two attempts on one case queue here.
 */
export async function examine(
  tx: Tx,
  caseId: string,
  proposal: Proposal,
  expected: CaseState = "working",
  byHand: ByHand = false,
): Promise<Checked> {
  const [found] = await tx
    .select({ state: cases.state, customerId: cases.customerId })
    .from(cases)
    .where(eq(cases.id, caseId))
    .for("update");
  if (!found) throw new Error("checkProposal: no such case");
  if (found.state !== expected)
    return no(`This case is already ${found.state}.`);

  const { action, orderNumber, amountCents } = proposal;
  if (!proposal.reply.trim()) return no("Missing reply.");

  // A part the action cannot use is refused, not dropped: the reply may
  // promise money or items that would then never move.
  if (!takesAmount(action) && amountCents !== null)
    return no(`Extra amountCents: ${action} moves no money.`);
  if (!takesLines(action) && proposal.lines.length)
    return no(`Extra lines: ${action} takes no items.`);
  const lines = new Map<string, number>();
  if (action === "reply_only") return { ok: true, order: null, lines };

  if (orderNumber === null) return no(`Missing orderNumber for ${action}.`);
  if (takesLines(action) && !proposal.lines.length)
    return no(`Missing lines for ${action}.`);
  if (takesAmount(action) && amountCents === null)
    return no(`Missing amountCents for ${action}.`);

  const number = parseOrderNumber(String(orderNumber));
  const [order] =
    number && found.customerId
      ? await tx
          .select()
          .from(shopOrders)
          .where(
            and(
              eq(shopOrders.number, number),
              eq(shopOrders.customerId, found.customerId),
            ),
          )
          .for("update")
      : [];
  // A hidden one is gone from the store, or too old to be copied again.
  if (!order || (order.hidden && !byHand))
    return no(`No such order: ${orderNumber}.`);
  if (order.misfit && !byHand)
    return no(misfitWords[order.misfit[0]](order.number));

  const never = byHand !== "asked" && ruledOut(order, action);
  if (never) return no(never);

  if (takesLines(action)) {
    const bought = await tx
      .select({
        id: shopOrderLines.id,
        quantity: shopOrderLines.quantity,
        name: shopProducts.name,
      })
      .from(shopOrderLines)
      .innerJoin(shopProducts, productOfLine)
      .where(eq(shopOrderLines.orderId, order.id));
    const settled = await settledLines(tx, order.id);
    for (const { lineId, quantity } of proposal.lines) {
      const line = bought.find((l) => l.id === lineId);
      const about = (words: string) =>
        no(`Line ${lineId} ${words}`, `${line?.name ?? "An item"} ${words}`);
      if (!line) return about(`is not in order ${orderNumber}.`);
      if (quantity < 1) return about("needs a quantity above 0.");
      const wanted = (lines.get(lineId) ?? 0) + quantity;
      const left =
        byHand === "asked" ? line.quantity : leftOfLine(order, line, settled);
      if (wanted > left) return about(notLeft(left, wanted));
      lines.set(lineId, wanted);
    }
  }

  if (takesAmount(action) && amountCents !== null) {
    const most = mostCents(order, action);
    if (amountCents < 1 || amountCents > most)
      return no(`Amount must be between 1 and ${most} cents for ${action}.`);
    if (action === "cancel_order" && amountCents !== most)
      return no(`Amount must be ${most} cents: cancelling refunds all of it.`);
  }
  return { ok: true, order, lines };
}

/** Texts that repeat what the crew was told of a line, with the item's name. */
export async function withItems(tx: Tx, texts: string[]): Promise<string[]> {
  const line =
    /\bLine (\S+)(?= (?:has \d+ left to settle|is not in order|needs a quantity))/g;
  const ids = texts.flatMap((t) => [...t.matchAll(line)].map((m) => m[1]));
  if (!ids.length) return texts;
  const named = await tx
    .select({ id: shopOrderLines.id, name: shopProducts.name })
    .from(shopOrderLines)
    .innerJoin(shopProducts, productOfLine)
    .where(inArray(shopOrderLines.id, ids));
  return texts.map((t) =>
    t.replace(
      line,
      (_, id) => named.find((n) => n.id === id)?.name ?? "An item",
    ),
  );
}

/** SHA-256 of the proposal with its keys sorted, so an approval binds to exactly it. */
export function hashProposal(p: Proposal): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sorted((v as Record<string, unknown>)[k])]),
          )
        : v;
  const { action, orderNumber, lines, amountCents, clauses, reply } = p;
  return createHash("sha256")
    .update(
      JSON.stringify(
        sorted({ action, orderNumber, lines, amountCents, clauses, reply }),
      ),
    )
    .digest("hex");
}

/** Stores a proposal as a new row. Proposals are never edited. */
export async function saveProposal(
  tx: Tx,
  caseId: string,
  p: Proposal,
  author: string,
): Promise<{ id: string; hash: string }> {
  const id = `prop_${randomUUID()}`;
  const hash = hashProposal(p);
  await tx.insert(proposals).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    id,
    caseId,
    action: p.action,
    orderNumber: p.orderNumber,
    lines: p.lines,
    amountCents: p.amountCents,
    clauses: p.clauses,
    reply: p.reply,
    hash,
    author,
  });
  return { id, hash };
}
