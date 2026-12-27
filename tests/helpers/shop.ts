import { eq, sql } from "drizzle-orm";
import { type Tx, withWorkspace } from "@/db/client";
import {
  cases,
  policyVersions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";
import { builtInDays, type Days } from "@/shop/policy";
import { bareWorkspace } from "./db";

export const now = new Date("2026-12-18T09:00:00Z");
type Status = "processing" | "in_transit" | "delivered" | "cancelled";
export type Setup = {
  status?: Status;
  refundedCents?: number;
  state?: "working" | "waiting" | "closed";
  /** Null for a sender who matches no customer. */
  customerId?: string | null;
  ordered?: Date;
  /** Null for no parcel on record. */
  due?: Date | null;
  delivered?: Date | null;
  message?: string;
};

const DAY = 86_400_000;
/** An order placed this many days ago, and delivered this many days after its due date. */
export function parcel(orderedDaysAgo: number, daysLate: number) {
  const ordered = new Date(Date.now() - orderedDaysAgo * DAY);
  const due = new Date(+ordered + 10 * DAY);
  return { ordered, due, delivered: new Date(+due + daysLate * DAY) };
}

/**
 * Two customers. c1 has order 10001: two stoves at $39 and a $24 hat, $102 in
 * all. It came five days ago, on time. c2 has order 10002. The case belongs to
 * c1.
 */
export async function shop({
  status = "delivered",
  refundedCents = 0,
  state = "working",
  customerId = "c1",
  // Recent whenever the tests run: the gate counts the days to today.
  ordered = new Date(Date.now() - 12 * DAY),
  due = new Date(+ordered + 7 * DAY),
  delivered = status === "delivered" ? due : undefined,
  message = "Please help.",
}: Setup = {}) {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    await tx.insert(shopCustomers).values(
      ["c1", "c2"].map((id) => ({
        workspaceId: ws,
        id,
        name: id,
        email: `${id}@example.com`,
        createdAt: now,
      })),
    );
    await tx.insert(shopProducts).values(
      [
        { id: "stove", priceCents: 3900 },
        { id: "hat", priceCents: 2400 },
      ].map((p) => ({
        ...p,
        workspaceId: ws,
        sku: p.id,
        name: p.id,
        category: "x",
      })),
    );
    const order = {
      workspaceId: ws,
      status,
      refundedCents,
      totalCents: 10200,
      cardLast4: "4242",
      orderedAt: ordered,
    };
    await tx.insert(shopOrders).values([
      { ...order, id: "o1", number: 10001, customerId: "c1" },
      { ...order, id: "o2", number: 10002, customerId: "c2" },
    ]);
    await tx.insert(shopOrderLines).values(
      ["o1", "o2"].flatMap((orderId) => [
        {
          workspaceId: ws,
          id: `${orderId}-stove`,
          orderId,
          productId: "stove",
          quantity: 2,
          unitCents: 3900,
        },
        {
          workspaceId: ws,
          id: `${orderId}-hat`,
          orderId,
          productId: "hat",
          quantity: 1,
          unitCents: 2400,
        },
      ]),
    );
    if (due && status !== "processing")
      await tx.insert(shopShipments).values({
        workspaceId: ws,
        id: "s1",
        orderId: "o1",
        carrier: "Northline",
        dueAt: due,
        deliveredAt: delivered,
      });
    await tx.insert(cases).values({
      workspaceId: ws,
      id: "case1",
      customerId,
      fromEmail: "c1@example.com",
      subject: "Help",
      message,
      state,
    });
  });
  return ws;
}

/** Saves a version of the shop's own policy, from 2 on. */
export async function savePolicy(
  tx: Tx,
  version: number,
  { clauses = [], ...days }: Partial<Days> & { clauses?: string[] },
) {
  await tx.insert(policyVersions).values({
    workspaceId: sql`current_setting('app.workspace_id', true)`,
    version,
    days: { ...builtInDays, ...days },
    clauses,
    author: "u1",
  });
}
/** Makes case1 one that was opened under these versions. */
export async function openedUnder(
  tx: Tx,
  policyVersion: number,
  limitsVersion = 0,
) {
  await tx
    .update(cases)
    .set({ policyVersion, limitsVersion })
    .where(eq(cases.id, "case1"));
}
