import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  caseEvents,
  cases,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { newestVersions } from "@/shop/book";
import { builtIn } from "@/shop/policy";

export type Ticket = { fromEmail: string; subject: string; message: string };
export type EventKind = (typeof caseEvents.$inferSelect)["kind"];
export type CaseDetail = Ticket & {
  state: (typeof cases.$inferSelect)["state"];
  customerId: string | null;
  reply: string | null;
  ask: unknown;
  events: { seq: number; kind: EventKind; data: unknown; costMicros: number }[];
  action: {
    kind: string;
    orderNumber: number;
    amountCents: number | null;
    items: { sku: string; quantity: number }[];
  } | null;
};

/** The workspace this transaction runs in, as set by withWorkspace. */
const workspaceId = sql<string>`current_setting('app.workspace_id', true)`;

/**
 * Stores a ticket. The customer is whoever has this address, whatever its
 * capitals, or nobody. The case keeps the address as it was sent.
 * It arrives at `at`, or now. It runs under the shop's newest policy and limits,
 * or, when its turns are `recorded`, under the built-in ones they were made with.
 */
export async function openCase(
  tx: Tx,
  ticket: Ticket,
  at?: Date,
  recorded = false,
): Promise<string> {
  const senders = await tx
    .select({ id: shopCustomers.id })
    .from(shopCustomers)
    .where(sql`lower(${shopCustomers.email}) = lower(${ticket.fromEmail})`)
    .limit(2);
  const { policyVersion, limitsVersion } = recorded
    ? builtIn
    : await newestVersions(tx);
  const id = `case_${randomUUID()}`;
  await tx.insert(cases).values({
    workspaceId,
    id,
    // Two customers with one address: we cannot tell which of them wrote.
    customerId: senders.length === 1 ? senders[0].id : null,
    fromEmail: ticket.fromEmail,
    subject: ticket.subject,
    message: ticket.message,
    state: "working",
    policyVersion,
    limitsVersion,
    createdAt: at,
  });
  return id;
}

export async function addEvent(
  tx: Tx,
  caseId: string,
  event: { seq: number; kind: EventKind; data: unknown; costMicros?: number },
): Promise<void> {
  await tx.insert(caseEvents).values({ workspaceId, caseId, ...event });
}

/** Whether a person stopped what they approved on this ask. */
export async function wasUndone(tx: Tx, caseId: string, askId: string) {
  const [found] = await tx
    .select({ seq: caseEvents.seq })
    .from(caseEvents)
    .where(
      and(
        eq(caseEvents.caseId, caseId),
        eq(caseEvents.kind, "undo"),
        sql`${caseEvents.data}->>'askId' = ${askId}`,
      ),
    )
    .limit(1);
  return Boolean(found);
}

export async function readCase(tx: Tx, caseId: string): Promise<CaseDetail> {
  const [found] = await tx
    .select({
      fromEmail: cases.fromEmail,
      subject: cases.subject,
      message: cases.message,
      state: cases.state,
      customerId: cases.customerId,
      reply: cases.reply,
      ask: cases.ask,
    })
    .from(cases)
    .where(eq(cases.id, caseId));
  if (!found) throw new Error("No such case");
  const events = await tx
    .select({
      seq: caseEvents.seq,
      kind: caseEvents.kind,
      data: caseEvents.data,
      costMicros: caseEvents.costMicros,
    })
    .from(caseEvents)
    .where(eq(caseEvents.caseId, caseId))
    .orderBy(asc(caseEvents.seq));
  const [action] = await tx
    .select({
      kind: shopActions.kind,
      orderNumber: shopOrders.number,
      amountCents: shopActions.amountCents,
      lines: shopActions.lines,
      orderId: shopActions.orderId,
    })
    .from(shopActions)
    .innerJoin(shopOrders, eq(shopOrders.id, shopActions.orderId))
    .where(eq(shopActions.caseId, caseId));
  if (!action) return { ...found, events, action: null };
  const skus = await tx
    .select({ lineId: shopOrderLines.id, sku: shopProducts.sku })
    .from(shopOrderLines)
    .innerJoin(shopProducts, eq(shopProducts.id, shopOrderLines.productId))
    .where(eq(shopOrderLines.orderId, action.orderId));
  const { lines, orderId: _, ...rest } = action;
  return {
    ...found,
    events,
    action: {
      ...rest,
      items: lines.map(({ lineId, quantity }) => ({
        sku: skus.find((s) => s.lineId === lineId)?.sku ?? lineId,
        quantity,
      })),
    },
  };
}
