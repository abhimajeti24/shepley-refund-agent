import { withWorkspace } from "@/db/client";
import {
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";
import { buildSampleShop } from "./sample";
import { sampleShopOnly } from "./store";

const BATCH = 500;

function* batches<T extends object>(rows: T[], workspaceId: string) {
  for (let i = 0; i < rows.length; i += BATCH)
    yield rows.slice(i, i + BATCH).map((row) => ({ ...row, workspaceId }));
}

/**
 * Fills a workspace with the sample shop. All or nothing, and safe to repeat:
 * a second run at the same moment waits on the first one's rows and then skips them.
 * Throws in the workspace of a store.
 */
export async function seedSampleShop(
  workspaceId: string,
  now = new Date(),
): Promise<void> {
  await withWorkspace(workspaceId, async (tx) => {
    await sampleShopOnly(tx);
    // Shipments go in last, so one shipment means the whole shop is there.
    const done = await tx
      .select({ id: shopShipments.id })
      .from(shopShipments)
      .limit(1);
    if (done.length) return;

    const shop = buildSampleShop(now);
    for (const rows of batches(shop.products, workspaceId))
      await tx.insert(shopProducts).values(rows).onConflictDoNothing();
    for (const rows of batches(shop.customers, workspaceId))
      await tx.insert(shopCustomers).values(rows).onConflictDoNothing();
    for (const rows of batches(shop.orders, workspaceId))
      await tx.insert(shopOrders).values(rows).onConflictDoNothing();
    for (const rows of batches(shop.lines, workspaceId))
      await tx.insert(shopOrderLines).values(rows).onConflictDoNothing();
    for (const rows of batches(shop.shipments, workspaceId))
      await tx.insert(shopShipments).values(rows).onConflictDoNothing();
  });
}
