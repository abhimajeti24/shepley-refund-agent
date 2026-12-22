import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";

const workspaceId = sql<string>`current_setting('app.workspace_id', true)`;
const DAY = 86_400_000;

/** One customer who bought one thing, with days counted from the order. */
export type Scene = {
  customer: string;
  product: { name: string; category: string; priceCents: number };
  orderedDaysAgo: number;
  dueAfter: number;
  deliveredAfter: number;
};
export type Placed = {
  orderNumber: number;
  lineId: string;
  email: string;
  /** Days in UTC, as YYYY-MM-DD. */
  orderedOn: string;
  dueOn: string;
  deliveredOn: string;
  sku: string;
};

/**
 * Adds a customer, a product and a delivered order to this workspace's shop,
 * dated from now, so a sample case reads the same on any day and in any shop.
 */
export async function placeOrder(
  tx: Tx,
  s: Scene,
  now = Date.now(),
): Promise<Placed> {
  const tag = randomUUID().slice(0, 8);
  const ordered = now - s.orderedDaysAgo * DAY;
  const after = (days: number) => new Date(ordered + days * DAY);
  const email = `${s.customer.split(" ")[0].toLowerCase()}.${tag}@example.com`;
  // ponytail: two samples started in the same instant can pick one number and
  // the second fails on the unique index; a lock is the upgrade if that bites.
  const [{ next }] = await tx
    .select({
      next: sql<number>`coalesce(max(${shopOrders.number}), 10481) + 1`.mapWith(
        Number,
      ),
    })
    .from(shopOrders);
  const sku = `TF-SAMPLE-${tag}`;
  const ids = {
    customer: `cus_${tag}`,
    product: `prd_${tag}`,
    order: `ord_${tag}`,
    line: `lin_${tag}`,
  };

  await tx.insert(shopCustomers).values({
    workspaceId,
    id: ids.customer,
    name: s.customer,
    email,
    createdAt: new Date(ordered),
  });
  await tx.insert(shopProducts).values({
    workspaceId,
    id: ids.product,
    sku,
    ...s.product,
  });
  await tx.insert(shopOrders).values({
    workspaceId,
    id: ids.order,
    number: next,
    customerId: ids.customer,
    status: "delivered",
    totalCents: s.product.priceCents,
    cardLast4: "4242",
    orderedAt: new Date(ordered),
  });
  await tx.insert(shopOrderLines).values({
    workspaceId,
    id: ids.line,
    orderId: ids.order,
    productId: ids.product,
    quantity: 1,
    unitCents: s.product.priceCents,
  });
  await tx.insert(shopShipments).values({
    workspaceId,
    id: `shp_${tag}`,
    orderId: ids.order,
    carrier: "Northline",
    dueAt: after(s.dueAfter),
    deliveredAt: after(s.deliveredAfter),
  });
  const day = (date: Date) => date.toISOString().slice(0, 10);
  return {
    orderNumber: next,
    lineId: ids.line,
    email,
    orderedOn: day(new Date(ordered)),
    dueOn: day(after(s.dueAfter)),
    deliveredOn: day(after(s.deliveredAfter)),
    sku,
  };
}
