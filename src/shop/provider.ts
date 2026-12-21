import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { shopActions, shopOrders } from "@/db/schema";
import { examine, type StoredProposal } from "./actions";

/**
 * Whatever moves the money or the goods. The key is the execution's id: the
 * provider must never act twice for one key, and must be able to say whether
 * it already acted.
 */
export type Provider = {
  apply(tx: Tx, key: string, p: StoredProposal): Promise<{ ref: string }>;
  lookup(tx: Tx, key: string): Promise<{ ref: string } | null>;
};

/**
 * The sample shop's bookkeeping, shared with every provider: the order's
 * refunded total and the action row that is the shop's record of the key.
 */
export async function recordInShop(
  tx: Tx,
  key: string,
  p: StoredProposal,
  id = `act_${randomUUID()}`,
): Promise<{ ref: string }> {
  const checked = await examine(tx, p.caseId, p);
  if (!checked.ok) throw new Error(checked.problem);
  const { order, lines } = checked;
  if (!order) throw new Error(`Nothing to carry out for ${p.action}`);
  const { action, amountCents } = p;
  if (amountCents !== null && action !== "store_credit")
    await tx
      .update(shopOrders)
      .set({
        refundedCents: sql`${shopOrders.refundedCents} + ${amountCents}`,
        ...(action === "cancel_order" && { status: "cancelled" }),
      })
      .where(eq(shopOrders.id, order.id));
  await tx.insert(shopActions).values({
    workspaceId: order.workspaceId,
    id,
    caseId: p.caseId,
    orderId: order.id,
    kind: action as Exclude<typeof action, "reply_only">,
    amountCents,
    lines: [...lines].map(([lineId, quantity]) => ({ lineId, quantity })),
    executionId: key,
  });
  return { ref: id };
}

/** The sample shop: its record of actions is the provider's own record. */
export const sampleShopProvider: Provider = {
  apply: (tx, key, p) => recordInShop(tx, key, p),

  async lookup(tx, key) {
    const [found] = await tx
      .select({ id: shopActions.id })
      .from(shopActions)
      .where(eq(shopActions.executionId, key));
    return found ? { ref: found.id } : null;
  },
};
