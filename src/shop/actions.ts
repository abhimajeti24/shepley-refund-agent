import { randomUUID } from "node:crypto";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import type { Tx } from "@/db/client";
import { cases, shopActions, shopOrderLines, shopOrders } from "@/db/schema";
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

type Result = { ok: true } | { ok: false; problem: string };
const no = (problem: string): Result => ({ ok: false, problem });

/** How many of each order line earlier refunds and replacements have settled. */
export async function settledLines(tx: Tx, orderId: string) {
  const earlier = await tx
    .select({ lines: shopActions.lines })
    .from(shopActions)
    .where(
      and(
        eq(shopActions.orderId, orderId),
        inArray(shopActions.kind, ["refund", "replacement"]),
      ),
    );
  const settled = new Map<string, number>();
  for (const { lineId, quantity } of earlier.flatMap((a) => a.lines))
    settled.set(lineId, (settled.get(lineId) ?? 0) + quantity);
  return settled;
}

/**
 * The only code that changes an order. It refuses what any shop's own system
 * would refuse and does not judge the policy, so a wrong judgement shows up in
 * the score. Nothing has changed when the result is not ok.
 */
export async function applyProposal(
  tx: Tx,
  caseId: string,
  proposal: Proposal,
  now: Date,
): Promise<Result> {
  // The case first and then the order, always, so two runs queue here.
  const [found] = await tx
    .select({ state: cases.state, customerId: cases.customerId })
    .from(cases)
    .where(eq(cases.id, caseId))
    .for("update");
  if (!found) throw new Error("applyProposal: no such case");
  if (found.state !== "working")
    return no(`This case is already ${found.state}.`);
  const close = () =>
    tx
      .update(cases)
      .set({ state: "closed", reply: proposal.reply })
      .where(eq(cases.id, caseId));

  const { action, orderNumber, amountCents } = proposal;
  if (!proposal.reply.trim()) return no("Missing reply.");

  const takesLines =
    action === "refund" ||
    action === "replacement" ||
    action === "return_label";
  const takesAmount =
    action === "refund" ||
    action === "store_credit" ||
    action === "cancel_order";
  // A part the action cannot use is refused, not dropped: the reply may
  // promise money or items that would then never move.
  if (!takesAmount && amountCents !== null)
    return no(`Extra amountCents: ${action} moves no money.`);
  if (!takesLines && proposal.lines.length)
    return no(`Extra lines: ${action} takes no items.`);
  if (action === "reply_only") {
    await close();
    return { ok: true };
  }

  if (orderNumber === null) return no(`Missing orderNumber for ${action}.`);
  if (takesLines && !proposal.lines.length)
    return no(`Missing lines for ${action}.`);
  if (takesAmount && amountCents === null)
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
  if (!order) return no(`No such order: ${orderNumber}.`);

  if (action === "cancel_order" && order.status !== "processing")
    return no("Already shipped or cancelled, so it cannot be cancelled.");
  if (action === "return_label" && order.status !== "delivered")
    return no("Not delivered, so there is nothing to send back.");

  const lines = new Map<string, number>();
  if (takesLines) {
    const bought = await tx
      .select({ id: shopOrderLines.id, quantity: shopOrderLines.quantity })
      .from(shopOrderLines)
      .where(eq(shopOrderLines.orderId, order.id));
    const settled = await settledLines(tx, order.id);
    for (const { lineId, quantity } of proposal.lines) {
      const line = bought.find((l) => l.id === lineId);
      if (!line) return no(`Line ${lineId} is not in order ${orderNumber}.`);
      if (quantity < 1) return no(`Line ${lineId} needs a quantity above 0.`);
      const wanted = (lines.get(lineId) ?? 0) + quantity;
      const left =
        order.status === "cancelled"
          ? 0
          : line.quantity - (settled.get(lineId) ?? 0);
      if (wanted > left)
        return no(
          `Line ${lineId} has ${left} left to settle, not ${wanted}. The rest was refunded or replaced before.`,
        );
      lines.set(lineId, wanted);
    }
  }

  if (takesAmount && amountCents !== null) {
    const left = order.totalCents - order.refundedCents;
    const most = action === "store_credit" ? order.totalCents : left;
    if (amountCents < 1 || amountCents > most)
      return no(`Amount must be between 1 and ${most} cents for ${action}.`);
    if (action === "cancel_order" && amountCents !== left)
      return no(`Amount must be ${left} cents: cancelling refunds all of it.`);
    if (action !== "store_credit")
      await tx
        .update(shopOrders)
        .set({
          refundedCents: order.refundedCents + amountCents,
          ...(action === "cancel_order" && { status: "cancelled" }),
        })
        .where(eq(shopOrders.id, order.id));
  }

  await tx.insert(shopActions).values({
    workspaceId: order.workspaceId,
    id: `act_${randomUUID()}`,
    caseId,
    orderId: order.id,
    kind: action,
    amountCents,
    lines: [...lines].map(([lineId, quantity]) => ({ lineId, quantity })),
    createdAt: now,
  });
  await close();
  return { ok: true };
}
