import { count, sum } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import { shopCustomers, shopOrders, shopShipments } from "@/db/schema";
import { buildSampleShop } from "@/shop/sample";
import { seedSampleShop } from "@/shop/seed";
import { createWorkspace, newEmail, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";

const now = new Date("2026-12-18T12:00:00Z");
const shop = buildSampleShop(now);
const daysAgo = (n: number) => new Date(now.getTime() - n * 86_400_000);
const countOrders = (ws: string) =>
  withWorkspace(ws, async (tx) => {
    const [row] = await tx.select({ n: count() }).from(shopOrders);
    return row.n;
  });

describe("the generated shop", () => {
  test("has the promised size", () =>
    expect([
      shop.products.length,
      shop.customers.length,
      shop.orders.length,
    ]).toEqual([40, 400, 1200]));

  test("same date, same shop", () =>
    expect(buildSampleShop(now)).toEqual(shop));

  test("no real email addresses, none used twice", () => {
    expect(shop.customers.every((c) => c.email.endsWith("@example.com"))).toBe(
      true,
    );
    expect(new Set(shop.customers.map((c) => c.email)).size).toBe(400);
  });

  test("five categories, six products marked final sale", () => {
    expect(new Set(shop.products.map((p) => p.category))).toEqual(
      new Set(["tents", "packs", "stoves", "clothing", "footwear"]),
    );
    expect(shop.products.filter((p) => p.finalSale)).toHaveLength(6);
  });

  test("order totals equal their lines, in whole positive cents", () => {
    const totals = new Map<string, number>();
    for (const l of shop.lines) {
      expect(Number.isInteger(l.unitCents) && l.unitCents > 0).toBe(true);
      totals.set(
        l.orderId,
        (totals.get(l.orderId) ?? 0) + l.quantity * l.unitCents,
      );
    }
    expect(
      shop.orders.filter((o) => totals.get(o.id) !== o.totalCents),
    ).toEqual([]);
  });

  test("no order lists the same product twice", () => {
    const seen = shop.lines.map((l) => `${l.orderId} ${l.productId}`);
    expect(new Set(seen).size).toBe(seen.length);
  });

  test("order numbers run from 10001 to 11200, oldest first", () => {
    expect(shop.orders.map((o) => o.number)).toEqual(
      Array.from({ length: 1200 }, (_, i) => 10001 + i),
    );
    const times = shop.orders.map((o) => o.orderedAt.getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test("dates make sense", () => {
    const orders = new Map(shop.orders.map((o) => [o.id, o]));
    const customers = new Map(shop.customers.map((c) => [c.id, c]));
    for (const o of shop.orders) {
      expect(o.orderedAt.getTime()).toBeLessThanOrEqual(now.getTime());
      expect(
        customers.get(o.customerId)?.createdAt.getTime(),
      ).toBeLessThanOrEqual(o.orderedAt.getTime());
    }
    const delivered = new Set<string>();
    for (const s of shop.shipments) {
      const ordered = orders.get(s.orderId)?.orderedAt.getTime() as number;
      expect(s.dueAt.getTime()).toBeGreaterThan(ordered);
      if (!s.deliveredAt) continue;
      delivered.add(s.orderId);
      expect(s.deliveredAt.getTime()).toBeGreaterThan(ordered);
      expect(s.deliveredAt.getTime()).toBeLessThanOrEqual(now.getTime());
    }
    for (const o of shop.orders)
      expect(o.status === "delivered").toBe(delivered.has(o.id));
  });

  test("a few parcels are late and a few are still on their way", () => {
    const late = shop.shipments.filter(
      (s) => s.deliveredAt && s.deliveredAt > s.dueAt,
    );
    const open = shop.orders.filter((o) => o.status !== "delivered");
    expect(late.length).toBeGreaterThan(30);
    expect(late.length).toBeLessThan(70);
    expect(open.length).toBeGreaterThan(20);
    expect(open.length).toBeLessThan(80);
  });

  test("order 10482 is the torn-tent case", () => {
    const order = shop.orders.find((o) => o.number === 10482);
    expect(order).toMatchObject({
      totalCents: 8400,
      cardLast4: "4242",
      orderedAt: daysAgo(34),
      status: "delivered",
    });
    expect(shop.customers.find((c) => c.id === order?.customerId)?.name).toBe(
      "Priya N.",
    );
    const lines = shop.lines.filter((l) => l.orderId === order?.id);
    expect(lines).toHaveLength(1);
    expect(lines[0].quantity).toBe(1);
    expect(
      shop.products.find((p) => p.id === lines[0].productId),
    ).toMatchObject({ category: "tents", finalSale: false, priceCents: 8400 });
    expect(shop.shipments.find((s) => s.orderId === order?.id)).toMatchObject({
      dueAt: daysAgo(24),
      deliveredAt: daysAgo(15),
    });
  });
});

describe.concurrent("seeding a workspace", () => {
  test("twice at once gives one shop, and again later changes nothing", async () => {
    const ws = await bareWorkspace();
    await Promise.all([seedSampleShop(ws), seedSampleShop(ws)]);
    expect(await countOrders(ws)).toBe(1200);
    await seedSampleShop(ws);
    expect(await countOrders(ws)).toBe(1200);
  });

  test("a failure halfway leaves nothing, and a retry completes it", async () => {
    const ws = await bareWorkspace();
    // This order takes number 10700 first, so the seed's own 10700 cannot be
    // written and the lines that belong to it fail.
    await withWorkspace(ws, async (tx) => {
      await tx.insert(shopCustomers).values({
        workspaceId: ws,
        id: "blocker",
        name: "Blocker",
        email: "blocker@example.com",
        createdAt: now,
      });
      await tx.insert(shopOrders).values({
        workspaceId: ws,
        id: "blocker",
        number: 10700,
        customerId: "blocker",
        status: "processing",
        totalCents: 1,
        cardLast4: "0000",
        orderedAt: now,
      });
    });
    await expect(seedSampleShop(ws)).rejects.toThrow();
    expect(await countOrders(ws)).toBe(1);
    await owner.query("delete from shop_orders where workspace_id = $1", [ws]);
    await seedSampleShop(ws);
    expect(await countOrders(ws)).toBe(1200);
  });

  test("a new workspace arrives with its shop filled", async () => {
    const { workspaceId } = await createWorkspace(
      await signIn(newEmail()),
      "Tarn & Field",
    );
    const [orders, shipments] = await withWorkspace(workspaceId, async (tx) => [
      await tx
        .select({ n: count(), cents: sum(shopOrders.totalCents) })
        .from(shopOrders),
      await tx.select({ n: count() }).from(shopShipments),
    ]);
    expect(orders[0].n).toBe(1200);
    expect(Number(orders[0].cents)).toBeGreaterThan(0);
    expect(shipments[0].n).toBeGreaterThan(1100);
  });
});
