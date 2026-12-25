import { and, desc, eq, notExists } from "drizzle-orm";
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
  /**
   * Once the case has closed on it. Shepley sends a customer nothing: the
   * shop's own system has to deliver it.
   */
  reply: string | null;
  /** While a person's answer is waited for. */
  question: { text: string; askedAt: string } | null;
  /** The case in Shepley. */
  url: string;
};

export async function apiCase(tx: Tx, id: string): Promise<ApiCase | null> {
  // One query, with the newest ask that nobody has answered: read after the
  // state, an answer given in between would leave "waiting" with no question.
  const [found] = await tx
    .select({
      state: cases.state,
      subject: cases.subject,
      createdAt: cases.createdAt,
      reply: cases.reply,
      question: asks.question,
      askedAt: asks.createdAt,
    })
    .from(cases)
    .leftJoin(
      asks,
      and(
        eq(asks.workspaceId, cases.workspaceId),
        eq(asks.caseId, cases.id),
        notExists(
          tx
            .select({ askId: decisions.askId })
            .from(decisions)
            .where(
              and(
                eq(decisions.workspaceId, asks.workspaceId),
                eq(decisions.askId, asks.id),
              ),
            ),
        ),
      ),
    )
    .where(eq(cases.id, id))
    .orderBy(desc(asks.createdAt))
    .limit(1);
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
  const { state, question, askedAt } = found;
  return {
    id,
    state,
    subject: found.subject,
    openedAt: found.createdAt.toISOString(),
    action: action ?? null,
    reply: found.reply,
    question:
      state === "waiting" && question !== null && askedAt
        ? { text: question, askedAt: askedAt.toISOString() }
        : null,
    url: new URL(`/cases/${id}`, env.BETTER_AUTH_URL).href,
  };
}
