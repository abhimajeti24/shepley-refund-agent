import { and, desc, eq, lt, sql, sum } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";

// None of these filter by workspace. They run inside withWorkspace, where
// Postgres returns one workspace's rows and no others.

/** Order numbers come from URLs. Null for anything that is not a plain positive integer. */
export function parseOrderNumber(value: string): number | null {
  if (!/^[1-9]\d{0,9}$/.test(value)) return null;
  const number = Number(value);
  return number <= 2_147_483_647 ? number : null;
}

const orderRow = {
  number: shopOrders.number,
  status: shopOrders.status,
  totalCents: shopOrders.totalCents,
  refundedCents: shopOrders.refundedCents,
  orderedAt: shopOrders.orderedAt,
};

const sameCustomer = and(
  eq(shopCustomers.workspaceId, shopOrders.workspaceId),
  eq(shopCustomers.id, shopOrders.customerId),
);

/**
 * Today's price of one, which may differ from what was paid. Null when nobody
 * knows it. A copied line has its own, taxed as the line was.
 */
export const priceToday = sql<
  number | null
>`coalesce(${shopOrderLines.todayCents}, ${shopProducts.priceCents})`;

/** Newest first. `next` is the cursor for the following page, or null on the last one. */
export async function listOrders(
  tx: Tx,
  { cursor, limit }: { cursor?: number; limit: number },
) {
  const rows = await tx
    .select({
      ...orderRow,
      customer: { id: shopCustomers.id, name: shopCustomers.name },
    })
    .from(shopOrders)
    .innerJoin(shopCustomers, sameCustomer)
    .where(cursor ? lt(shopOrders.number, cursor) : undefined)
    .orderBy(desc(shopOrders.number))
    .limit(limit + 1);
  const orders = rows.slice(0, limit);
  return {
    orders,
    next: rows.length > limit ? orders[orders.length - 1].number : null,
  };
}
export type OrderRow = Awaited<ReturnType<typeof listOrders>>["orders"][number];

export async function getOrder(tx: Tx, number: number) {
  const [found] = await tx
    .select({
      id: shopOrders.id,
      ...orderRow,
      cardLast4: shopOrders.cardLast4,
      misfit: shopOrders.misfit,
      hidden: shopOrders.hidden,
      customer: {
        id: shopCustomers.id,
        name: shopCustomers.name,
        email: shopCustomers.email,
      },
    })
    .from(shopOrders)
    .innerJoin(shopCustomers, sameCustomer)
    .where(eq(shopOrders.number, number));
  if (!found) return null;
  const { id, ...order } = found;
  const lines = await tx
    .select({
      id: shopOrderLines.id,
      name: shopProducts.name,
      sku: shopProducts.sku,
      finalSale: shopProducts.finalSale,
      quantity: shopOrderLines.quantity,
      unitCents: shopOrderLines.unitCents,
      priceCents: priceToday,
    })
    .from(shopOrderLines)
    .innerJoin(
      shopProducts,
      and(
        eq(shopProducts.workspaceId, shopOrderLines.workspaceId),
        eq(shopProducts.id, shopOrderLines.productId),
      ),
    )
    .where(eq(shopOrderLines.orderId, id))
    .orderBy(shopOrderLines.id);
  const [shipment] = await tx
    .select({
      carrier: shopShipments.carrier,
      dueAt: shopShipments.dueAt,
      deliveredAt: shopShipments.deliveredAt,
    })
    .from(shopShipments)
    .where(eq(shopShipments.orderId, id));
  return { ...order, lines, shipment: shipment ?? null };
}
export type OrderDetail = NonNullable<Awaited<ReturnType<typeof getOrder>>>;

/** What an order had in store credit, in cents. */
export async function storeCreditOf(tx: Tx, number: number): Promise<number> {
  const [given] = await tx
    .select({ cents: sum(shopActions.amountCents).mapWith(Number) })
    .from(shopActions)
    .innerJoin(
      shopOrders,
      and(
        eq(shopOrders.workspaceId, shopActions.workspaceId),
        eq(shopOrders.id, shopActions.orderId),
      ),
    )
    .where(
      and(eq(shopOrders.number, number), eq(shopActions.kind, "store_credit")),
    );
  return given?.cents ?? 0;
}

/** A customer and their 20 newest orders. */
export async function getCustomer(tx: Tx, id: string) {
  if (!/^[\w-]{1,64}$/.test(id)) return null;
  const [customer] = await tx
    .select({
      id: shopCustomers.id,
      name: shopCustomers.name,
      email: shopCustomers.email,
      createdAt: shopCustomers.createdAt,
    })
    .from(shopCustomers)
    .where(eq(shopCustomers.id, id));
  if (!customer) return null;
  const orders = await tx
    .select(orderRow)
    .from(shopOrders)
    .where(eq(shopOrders.customerId, id))
    .orderBy(desc(shopOrders.number))
    .limit(20);
  return { ...customer, orders };
}
export type CustomerDetail = NonNullable<
  Awaited<ReturnType<typeof getCustomer>>
>;
