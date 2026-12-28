import { and, desc, eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { asks, cases, decisions, shopActions, shopOrders } from "@/db/schema";
import type { Action } from "@/gate/limits";
import { env } from "@/lib/env";
import { type Currency, currencyOf } from "@/shop/store";
import { arrival } from "./arrival";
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
    /** What the shop sells in, so what the amount is in. */
    currency: Currency;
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

/** Only of a ticket that was sent with a key, whichever key of the shop. */
export async function apiCase(tx: Tx, id: string): Promise<ApiCase | null> {
  // One query: read after the state, an answer given in between would leave
  // "waiting" with no question. An ask that was put again never gets an answer,
  // so only the newest one can be open.
  const [found] = await tx
    .select({
      state: cases.state,
      subject: cases.subject,
      createdAt: cases.createdAt,
      reply: cases.reply,
      question: asks.question,
      askedAt: asks.createdAt,
      answered: decisions.askId,
    })
    .from(cases)
    .leftJoin(
      asks,
      and(eq(asks.workspaceId, cases.workspaceId), eq(asks.caseId, cases.id)),
    )
    .leftJoin(
      decisions,
      and(
        eq(decisions.workspaceId, asks.workspaceId),
        eq(decisions.askId, asks.id),
      ),
    )
    .where(and(eq(cases.id, id), eq(arrival, "api")))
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
  const { state, question, askedAt, answered } = found;
  return {
    id,
    state,
    subject: found.subject,
    openedAt: found.createdAt.toISOString(),
    action: action ? { ...action, currency: await currencyOf(tx) } : null,
    reply: found.reply,
    question:
      state === "waiting" && question !== null && askedAt && !answered
        ? { text: question, askedAt: askedAt.toISOString() }
        : null,
    url: new URL(`/cases/${id}`, env.BETTER_AUTH_URL).href,
  };
}
