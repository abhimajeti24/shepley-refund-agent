import { randomUUID } from "node:crypto";
import type { Member } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import type { Currency } from "@/shop/store";
import type { ShopifyOrder } from "@/shopify/queries";
import { madeUpApps, standIn } from "../../e2e/shopify-stand-in";
import { bareWorkspace, owner } from "./db";

/**
 * Starts the stand-in with stores that no other file has, and sets the settings
 * that lead to it. The app reads those once, when it is first imported, so call
 * this in `vi.hoisted`. For the same reason this file imports the app late.
 */
export async function startShopify() {
  const apps = madeUpApps(150, `example-store-${randomUUID()}`);
  const shopify = await standIn(apps);
  Object.assign(process.env, {
    SHOPIFY_APPS: JSON.stringify(apps),
    SHOPIFY_TOKEN_KEY: "5a".repeat(32),
    SHOPIFY_API: shopify.origin,
  });
  const free = Object.keys(apps);

  /** Someone new in this workspace. */
  async function member(workspaceId: string, role: Role = "admin") {
    const { person } = await import("./auth");
    const { userId } = await person(workspaceId, role);
    return { userId, workspaceId, role } satisfies Member;
  }
  /** A workspace for a store of its own, not connected yet, and its admin. */
  async function shop() {
    const address = free.pop();
    if (!address) throw new Error("make more stores");
    const workspaceId = await bareWorkspace();
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [workspaceId, address],
    );
    return {
      address,
      workspaceId,
      admin: await member(workspaceId),
      it: shopify.of(address),
    };
  }
  /** Presses Connect and approves at Shopify. Gives what comes back, unread. */
  async function approve(as: Member, now?: Date) {
    const { beginConnect } = await import("@/shopify/access");
    const to = await beginConnect(as, now);
    // A file that loads the app anew could lose the setting on the way.
    if (!to.startsWith(`${shopify.origin}/`)) throw new Error("not here");
    const page = await (await fetch(to)).text();
    const link = page.match(/href="([^"]+)"/)?.[1].replaceAll("&amp;", "&");
    if (!link) throw new Error("nothing to approve");
    return new URL(link).searchParams;
  }
  /** The same with a store that is connected and sells in this currency. */
  async function connected(currency: Currency = "USD") {
    const made = await shop();
    made.it.currency = currency;
    const { finishConnect } = await import("@/shopify/access");
    const back = await approve(made.admin);
    const problem = await finishConnect(back, made.admin);
    if (problem) throw new Error(`not connected: ${problem}`);
    return made;
  }
  /** And with the policy confirmed, so that it takes tickets. */
  async function ready(currency?: Currency) {
    const made = await connected(currency);
    await owner.query(
      "update stores set policy_confirmed_at = now(), policy_confirmed_by = $2 where workspace_id = $1",
      [made.workspaceId, made.admin.userId],
    );
    return made;
  }
  // The same object, so that a test can change how it delivers a message.
  const more = { apps, member, shop, approve, connected, ready };
  return Object.assign(shopify, more);
}

export const amount = (text: string) => ({ shopMoney: { amount: text } });
/**
 * An order in Shopify's form that fits, for a test to change. A tent and two
 * hats with an order discount, tax on top and shipping, in dollars. The second
 * card paid it, and one parcel came a day late.
 */
export function orderAtShopify(number = 1007): ShopifyOrder {
  const id = (kind: string, n: number) =>
    `gid://shopify/${kind}/${number * 100 + n}`;
  const payment = {
    gateway: "shopify_payments",
    manualPaymentGateway: false,
    amountSet: amount("148.86"),
    paymentDetails: { number: "•••• •••• •••• 4242" },
  };
  return {
    id: id("Order", 0),
    number,
    processedAt: "2026-12-01T10:00:00Z",
    cancelledAt: null,
    edited: false,
    sourceName: "web",
    returnStatus: "NO_RETURN",
    currencyCode: "USD",
    presentmentCurrencyCode: "USD",
    taxesIncluded: false,
    displayFinancialStatus: "PAID",
    totalPriceSet: amount("148.86"),
    totalRefundedSet: amount("0.0"),
    currentTotalDutiesSet: null,
    originalTotalDutiesSet: null,
    currentTotalAdditionalFeesSet: null,
    originalTotalAdditionalFeesSet: null,
    transactions: [
      {
        ...payment,
        kind: "SALE",
        status: "FAILURE",
        paymentDetails: { number: "•••• •••• •••• 1111" },
      },
      { ...payment, kind: "AUTHORIZATION", status: "SUCCESS" },
      { ...payment, kind: "CAPTURE", status: "SUCCESS" },
    ],
    fulfillments: [
      {
        id: id("Fulfillment", 0),
        status: "SUCCESS",
        displayStatus: "DELIVERED",
        deliveredAt: "2026-12-09T15:00:00Z",
        estimatedDeliveryAt: "2026-12-08T18:00:00Z",
        trackingInfo: [{ company: "UPS" }],
      },
    ],
    refunds: [],
    lineItems: {
      pageInfo: { hasNextPage: false },
      nodes: [
        {
          id: id("LineItem", 1),
          name: "Scar tent - Green",
          sku: "TENT-1",
          quantity: 1,
          unfulfilledQuantity: 0,
          isGiftCard: false,
          originalTotalSet: amount("100.0"),
          discountAllocations: [{ allocatedAmountSet: amount("10.0") }],
          taxLines: [
            { priceSet: amount("5.40") },
            { priceSet: amount("1.80") },
          ],
          duties: [],
          variant: { id: "gid://shopify/ProductVariant/501", price: "100.00" },
          product: { productType: "Tents", tags: ["outdoor"] },
        },
        {
          id: id("LineItem", 2),
          name: "Wool hat",
          sku: "",
          quantity: 2,
          unfulfilledQuantity: 0,
          isGiftCard: false,
          originalTotalSet: amount("48.0"),
          discountAllocations: [{ allocatedAmountSet: amount("4.8") }],
          taxLines: [{ priceSet: amount("3.46") }],
          duties: [],
          variant: { id: "gid://shopify/ProductVariant/502", price: "20.00" },
          product: { productType: "Hats", tags: ["wool", "Final-Sale"] },
        },
      ],
    },
  };
}

/**
 * The same, placed 12 days ago and there on time a week later, whenever the
 * tests run: the gate counts the days to today.
 */
export function lately(number?: number): ShopifyOrder {
  const order = orderAtShopify(number);
  const ago = (days: number) =>
    new Date(Date.now() - days * 86_400_000).toISOString();
  order.processedAt = ago(12);
  Object.assign(order.fulfillments[0], {
    deliveredAt: ago(5),
    estimatedDeliveryAt: ago(5),
  });
  return order;
}

/** With nothing on final sale, or the policy's own question about damage is first. */
export function plain(number?: number): ShopifyOrder {
  const order = lately(number);
  for (const line of order.lineItems.nodes)
    line.product = { productType: "Hats", tags: [] };
  return order;
}

/** The same order in a store that sells in rupees. */
export const inRupees = (order: ShopifyOrder): ShopifyOrder => ({
  ...order,
  currencyCode: "INR",
  presentmentCurrencyCode: "INR",
});

/** The row of this workspace's store, as the database holds it. */
export async function rowOf(workspaceId: string) {
  const { rows } = await owner.query(
    "select * from stores where workspace_id = $1",
    [workspaceId],
  );
  return rows[0];
}
