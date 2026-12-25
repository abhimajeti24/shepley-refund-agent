import { and, desc, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { asks, cases, decisions, shopActions, shopOrders } from "@/db/schema";
import type { Action } from "@/gate/limits";
import { env } from "@/lib/env";
import type { caseStates } from "./facts";

/** A case as the shop's own system sees it, without what the customer sent. */
export type ApiCase = {
  id: string;
  state: (typeof caseStates)[number];
  subject: string;
  openedAt: string;
  /** What the shop did, once it has. */
  action: {
    type: Action;
    orderNumber: number | null;
    amountCents: number | null;
  } | null;
  /** Once sent. */
  reply: string | null;
  /** While a person's answer is waited for. */
  question: { text: string; askedAt: string } | null;
  /** The case in Shepley. */
  url: string;
};

export async function apiCase(tx: Tx, id: string): Promise<ApiCase | null> {
  const [found] = await tx
    .select({
      state: cases.state,
      subject: cases.subject,
      createdAt: cases.createdAt,
      reply: cases.reply,
    })
    .from(cases)
    .where(eq(cases.id, id));
  if (!found) return null;
  // The shop's own record, never what was only proposed or approved.
  const [action] = await tx
    .select({
      type: shopActions.kind,
      orderNumber: shopOrders.number,
      amountCents: shopActions.amountCents,
    })
    .from(shopActions)
    .innerJoin(shopOrders, eq(shopOrders.id, shopActions.orderId))
    .where(eq(shopActions.caseId, id));
  const [open] =
    found.state === "waiting"
      ? await tx
          .select({ text: asks.question, askedAt: asks.createdAt })
          .from(asks)
          .leftJoin(
            decisions,
            and(
              eq(decisions.workspaceId, asks.workspaceId),
              eq(decisions.askId, asks.id),
            ),
          )
          .where(and(eq(asks.caseId, id), isNull(decisions.askId)))
          .orderBy(desc(asks.createdAt))
          .limit(1)
      : [];
  return {
    id,
    state: found.state,
    subject: found.subject,
    openedAt: found.createdAt.toISOString(),
    action: action ?? null,
    reply: found.reply,
    question: open
      ? { text: open.text, askedAt: open.askedAt.toISOString() }
      : null,
    url: new URL(`/cases/${id}`, env.BETTER_AUTH_URL).href,
  };
}
