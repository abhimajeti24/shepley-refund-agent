import { and, eq, inArray, isNull, notInArray, sql } from "drizzle-orm";
import { withWorkspace } from "@/db/client";
import {
  cases,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
  shopShipments,
} from "@/db/schema";
import { logKind } from "@/lib/log";
import { storeOf } from "@/shop/store";
import { asking } from "./access";
import { ShopifyDenied, ShopifyGone } from "./calls";
import { idOf, type Rows, rowsOf } from "./order";
import { ONE_ORDER, OneOrder, SENDER, Sender } from "./queries";

/** For all questions of one copy together, unless a person waits for a page. */
const TIME = 20_000;
/** How old a copy may be that a person decides from, or that a reply rests on. */
export const RECENT = 60_000;
/** Shopify charges a question by its size, and these are large. */
const AT_ONCE = 5;

/** The new value of a column, for a row that is there already. */
const given = ({ name }: { name: string }) =>
  sql`excluded.${sql.identifier(name)}`;

/**
 * Copies the orders of whoever wrote this case. "sample" when the workspace has
 * no store, "fresh" when the copy is younger than `maxAgeMs`. Throws
 * ShopifyDown, ShopifyGone or ShopifyDenied, and then nothing has changed.
 */
export async function copyFor(
  workspaceId: string,
  caseId: string,
  maxAgeMs = 0,
  timeMs = TIME,
): Promise<"sample" | "fresh" | "copied"> {
  const start = await withWorkspace(workspaceId, async (tx) => {
    const store = await storeOf(tx);
    if (!store) return null;
    const [found] = await tx
      .select({
        fromEmail: cases.fromEmail,
        customerId: cases.customerId,
        copiedAt: shopCustomers.copiedAt,
        // One clock for every copy, whatever server makes it.
        began: sql`now()`.mapWith(shopCustomers.copiedAt),
      })
      .from(cases)
      .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
      // One whose words were deleted names nobody to ask about.
      .where(and(eq(cases.id, caseId), isNull(cases.blankedAt)));
    if (!found) throw new Error("copyFor: no such case");
    return { ...found, currency: store.currency };
  });
  if (!start) return "sample";
  const { currency, began, copiedAt } = start;
  if (copiedAt && +began - +copiedAt < maxAgeMs) return "fresh";

  // Everything is asked before anything is written, so that no connection to
  // the database waits for Shopify and no half of a copy is stored.
  const ask = asking(workspaceId, AbortSignal.timeout(timeMs));
  // Shopify keeps addresses in small letters.
  const email = start.fromEmail.toLowerCase();
  const { shop, customerByIdentifier: sender } = await ask(
    SENDER,
    { email },
    Sender,
  );
  if (!currency || shop.currencyCode !== currency)
    throw new Error(
      "The store has another currency than when it was connected",
    );
  const ids = sender?.orders.nodes.map((o) => o.id) ?? [];
  const copied: Rows[] = [];
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    const answers = await Promise.all(
      ids.slice(i, i + AT_ONCE).map((id) => ask(ONE_ORDER, { id }, OneOrder)),
    );
    for (const { order } of answers)
      if (order)
        copied.push(
          rowsOf(order, { currency, taxesIncluded: shop.taxesIncluded }),
        );
  }

  // Of nobody, what is left to do is to say so on the case.
  const customerId = sender ? idOf(sender.id) : start.customerId;
  if (!customerId) return "copied";
  await withWorkspace(workspaceId, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext(${`copy:${workspaceId}${customerId}`}))`,
    );
    // Locked, as `blank_case` deletes the name of whoever has no case left, and
    // the case that keeps it is only written below.
    const [before] = await tx
      .select({ copiedAt: shopCustomers.copiedAt })
      .from(shopCustomers)
      .where(eq(shopCustomers.id, customerId))
      .for("update");
    /** One that began later is stored already. */
    const old = !!before?.copiedAt && before.copiedAt > began;
    if (!sender) {
      // The orders are somebody's who still exists, so they stay as they are.
      // Nor may this undo what a later copy found.
      if (!old)
        await tx
          .update(cases)
          .set({ customerId: null })
          .where(and(eq(cases.id, caseId), eq(cases.customerId, customerId)));
      return;
    }

    if (!old) {
      const row = {
        name: sender.displayName,
        email: sender.defaultEmailAddress?.emailAddress ?? email,
        createdAt: new Date(sender.createdAt),
        copiedAt: began,
      };
      await tx
        .insert(shopCustomers)
        .values({ workspaceId, id: customerId, ...row })
        .onConflictDoUpdate({
          target: [shopCustomers.workspaceId, shopCustomers.id],
          set: row,
        });
    }
    // The case before its orders, as whoever carries a proposal out locks them.
    await tx.update(cases).set({ customerId }).where(eq(cases.id, caseId));
    if (old) return;

    const orderIds = copied.map(({ order }) => order.id);
    await tx
      .update(shopOrders)
      .set({ hidden: true })
      .where(
        and(
          eq(shopOrders.customerId, customerId),
          notInArray(shopOrders.id, orderIds),
        ),
      );
    if (!orderIds.length) return;

    const mine = <T>(rows: T[]) => rows.map((r) => ({ workspaceId, ...r }));
    // Several orders can have the same product, and the newest one's counts.
    // Sorted, as other customers can have it too: without that, two copies
    // could each wait for a row that the other one holds.
    const products = [
      ...new Map(
        copied
          .toReversed()
          .flatMap((c) => c.products)
          .map((p) => [p.id, p]),
      ).values(),
    ].sort((a, b) => (a.id < b.id ? -1 : 1));
    if (products.length)
      await tx
        .insert(shopProducts)
        .values(mine(products))
        .onConflictDoUpdate({
          target: [shopProducts.workspaceId, shopProducts.id],
          set: {
            sku: given(shopProducts.sku),
            name: given(shopProducts.name),
            category: given(shopProducts.category),
            finalSale: given(shopProducts.finalSale),
          },
        });
    await tx
      .insert(shopOrders)
      .values(mine(copied.map((c) => ({ ...c.order, customerId }))))
      .onConflictDoUpdate({
        target: [shopOrders.workspaceId, shopOrders.id],
        set: {
          number: given(shopOrders.number),
          customerId: given(shopOrders.customerId),
          status: given(shopOrders.status),
          totalCents: given(shopOrders.totalCents),
          refundedCents: given(shopOrders.refundedCents),
          cardLast4: given(shopOrders.cardLast4),
          orderedAt: given(shopOrders.orderedAt),
          misfit: given(shopOrders.misfit),
          hidden: false,
        },
      });
    // Items and parcels can go. What was done to an order only grows.
    await tx
      .delete(shopOrderLines)
      .where(inArray(shopOrderLines.orderId, orderIds));
    await tx
      .delete(shopShipments)
      .where(inArray(shopShipments.orderId, orderIds));
    const lines = copied.flatMap((c) => c.lines);
    if (lines.length) await tx.insert(shopOrderLines).values(mine(lines));
    const parcels = copied.flatMap((c) => c.shipments);
    if (parcels.length) await tx.insert(shopShipments).values(mine(parcels));
    const refunds = copied.flatMap((c) => c.refunds);
    if (refunds.length)
      await tx.insert(shopActions).values(mine(refunds)).onConflictDoNothing();
  });
  return "copied";
}

/**
 * The same for whoever goes on without a copy, and only has to know why there
 * is none: "gone" when Shopify does not let the app in, or not to all it needs,
 * "down" for everything else. In a sample shop it is one query, and what breaks
 * there is thrown.
 */
export async function tryCopy(
  workspaceId: string,
  caseId: string,
  maxAgeMs?: number,
  timeMs?: number,
): Promise<"sample" | "fresh" | "copied" | "down" | "gone"> {
  if (!(await withWorkspace(workspaceId, storeOf))) return "sample";
  try {
    return await copyFor(workspaceId, caseId, maxAgeMs, timeMs);
  } catch (e) {
    logKind("copying orders", e);
    return e instanceof ShopifyGone || e instanceof ShopifyDenied
      ? "gone"
      : "down";
  }
}
