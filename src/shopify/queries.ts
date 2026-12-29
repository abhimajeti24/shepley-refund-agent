import { z } from "zod";

// Each text was checked against Shopify's schema of the version in calls.ts.
// Of each answer only what is used here is read.

/**
 * Whether Shepley sees what it needs. Ten customers and not one, as some leave
 * only a phone number.
 */
export const PROBE = `query Probe {
  shop { name myshopifyDomain currencyCode }
  customers(first: 10) { nodes { defaultEmailAddress { emailAddress } } }
  orders(first: 1) { nodes { id } }
  products(first: 1) { nodes { id } }
}`;
export const Probe = z.object({
  shop: z.object({
    name: z.string(),
    myshopifyDomain: z.string(),
    currencyCode: z.string(),
  }),
  customers: z.object({
    nodes: z.array(
      z.object({
        defaultEmailAddress: z.object({ emailAddress: z.string() }).nullable(),
      }),
    ),
  }),
});

/** Asks for a message to this address when the app is removed. */
export const FOLLOW = `mutation Follow($uri: String!) {
  webhookSubscriptionCreate(topic: APP_UNINSTALLED, webhookSubscription: { uri: $uri }) {
    userErrors { message }
  }
}`;
export const Follow = z.object({
  webhookSubscriptionCreate: z.object({
    userErrors: z.array(z.object({ message: z.string() })),
  }),
});

/** Asks for next to nothing: whether the access still works. */
export const STILL = "query Still { shop { myshopifyDomain } }";
export const Still = z.object({
  shop: z.object({ myshopifyDomain: z.string() }),
});

const Money = z.object({ shopMoney: z.object({ amount: z.string() }) });
/** Like gid://shopify/Order/1234. */
const Id = z.string().regex(/\/\d+$/);
const nodes = <T>(of: z.ZodType<T>) => z.object({ nodes: z.array(of) });

/** Shopify gives an app like this one no order that is older. */
export const SHOWN_DAYS = 60;
/** Whoever has this address, in small letters, and their newest orders. */
export const SENDER = `query Sender($email: String!) {
  shop { currencyCode taxesIncluded }
  customerByIdentifier(identifier: { emailAddress: $email }) {
    id displayName createdAt
    defaultEmailAddress { emailAddress }
    orders(first: 20, sortKey: PROCESSED_AT, reverse: true) { nodes { id } }
  }
}`;
export const Sender = z.object({
  shop: z.object({ currencyCode: z.string(), taxesIncluded: z.boolean() }),
  customerByIdentifier: z
    .object({
      id: Id,
      displayName: z.string(),
      createdAt: z.string(),
      defaultEmailAddress: z.object({ emailAddress: z.string() }).nullable(),
      orders: nodes(z.object({ id: Id })),
    })
    .nullable(),
});

/** How many of each one answer holds. With as many as that, some may be missing. */
export const most = {
  payments: 20,
  parcels: 10,
  refunds: 10,
  refundLines: 50,
  refundPayments: 5,
};
export const ONE_ORDER = `query OneOrder($id: ID!) {
  order(id: $id) {
    id number processedAt cancelledAt edited sourceName returnStatus
    currencyCode presentmentCurrencyCode taxesIncluded displayFinancialStatus
    totalPriceSet { shopMoney { amount } }
    totalRefundedSet { shopMoney { amount } }
    currentTotalDutiesSet { shopMoney { amount } }
    originalTotalDutiesSet { shopMoney { amount } }
    currentTotalAdditionalFeesSet { shopMoney { amount } }
    originalTotalAdditionalFeesSet { shopMoney { amount } }
    transactions(first: ${most.payments}) {
      kind status gateway manualPaymentGateway
      amountSet { shopMoney { amount } }
      paymentDetails { ... on CardPaymentDetails { number } }
    }
    fulfillments(first: ${most.parcels}) {
      id status displayStatus deliveredAt estimatedDeliveryAt
      trackingInfo(first: 1) { company }
    }
    refunds(first: ${most.refunds}) {
      id processedAt note
      totalRefundedSet { shopMoney { amount } }
      transactions(first: ${most.refundPayments}) { nodes { kind status } }
      refundLineItems(first: ${most.refundLines}) { nodes { quantity lineItem { id } } }
    }
    lineItems(first: 50) {
      pageInfo { hasNextPage }
      nodes {
        id name sku quantity unfulfilledQuantity isGiftCard
        originalTotalSet { shopMoney { amount } }
        discountAllocations { allocatedAmountSet { shopMoney { amount } } }
        taxLines { priceSet { shopMoney { amount } } }
        duties { id }
        variant { id price }
        product { productType tags }
      }
    }
  }
}`;
const Order = z.object({
  id: Id,
  number: z.number(),
  processedAt: z.string(),
  cancelledAt: z.string().nullable(),
  edited: z.boolean(),
  sourceName: z.string().nullable(),
  returnStatus: z.string(),
  currencyCode: z.string(),
  presentmentCurrencyCode: z.string(),
  taxesIncluded: z.boolean(),
  displayFinancialStatus: z.string().nullable(),
  totalPriceSet: Money,
  totalRefundedSet: Money,
  currentTotalDutiesSet: Money.nullable(),
  originalTotalDutiesSet: Money.nullable(),
  currentTotalAdditionalFeesSet: Money.nullable(),
  originalTotalAdditionalFeesSet: Money.nullable(),
  transactions: z.array(
    z.object({
      kind: z.string(),
      status: z.string(),
      gateway: z.string().nullable(),
      manualPaymentGateway: z.boolean(),
      amountSet: Money,
      /** Without a number when it was no card. */
      paymentDetails: z.object({ number: z.string().nullish() }).nullable(),
    }),
  ),
  fulfillments: z.array(
    z.object({
      id: Id,
      status: z.string(),
      displayStatus: z.string().nullable(),
      deliveredAt: z.string().nullable(),
      estimatedDeliveryAt: z.string().nullable(),
      trackingInfo: z.array(z.object({ company: z.string().nullable() })),
    }),
  ),
  refunds: z.array(
    z.object({
      id: Id,
      processedAt: z.string(),
      note: z.string().nullable(),
      totalRefundedSet: Money,
      transactions: nodes(z.object({ status: z.string() })),
      refundLineItems: nodes(
        z.object({ quantity: z.number(), lineItem: z.object({ id: Id }) }),
      ),
    }),
  ),
  lineItems: nodes(
    z.object({
      id: Id,
      name: z.string(),
      sku: z.string().nullable(),
      quantity: z.number(),
      unfulfilledQuantity: z.number(),
      isGiftCard: z.boolean(),
      originalTotalSet: Money,
      discountAllocations: z.array(z.object({ allocatedAmountSet: Money })),
      taxLines: z.array(z.object({ priceSet: Money })),
      duties: z.array(z.object({ id: z.string() })),
      variant: z.object({ id: Id, price: z.string() }).nullable(),
      product: z
        .object({ productType: z.string(), tags: z.array(z.string()) })
        .nullable(),
    }),
  ).extend({ pageInfo: z.object({ hasNextPage: z.boolean() }) }),
});
export type ShopifyOrder = z.infer<typeof Order>;
/** Null for one that is gone, or that Shopify shows no more. */
export const OneOrder = z.object({ order: Order.nullable() });

/** What an order was paid with. */
export const PAYMENT = `query Payment($id: ID!) {
  order(id: $id) {
    transactions(first: ${most.payments}) { id kind status gateway }
  }
}`;
export const Payment = z.object({
  order: z
    .object({
      transactions: z.array(
        z.object({
          id: Id,
          kind: z.string(),
          status: z.string(),
          gateway: z.string().nullable(),
        }),
      ),
    })
    .nullable(),
});

/** Shopify remembers a key for 24 hours, and does nothing twice for one. */
export const REFUND = `mutation Refund($input: RefundInput!, $key: String!) {
  refundCreate(input: $input) @idempotent(key: $key) {
    refund { id }
    userErrors { message }
  }
}`;
export const Refund = z.object({
  refundCreate: z.object({
    refund: z.object({ id: Id }).nullable(),
    userErrors: z.array(z.object({ message: z.string() })),
  }),
});

/**
 * Cancels an order and gives back all that is left of what was paid for it. It
 * only starts that: an order that is cancelled is the one proof that it happened.
 */
export const CANCEL = `mutation Cancel($id: ID!, $note: String!) {
  orderCancel(orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: $note, refundMethod: { originalPaymentMethodsRefund: true }) {
    job { id }
    orderCancelUserErrors { code message }
  }
}`;
export const Cancel = z.object({
  orderCancel: z.object({
    job: z.object({ id: z.string().min(1) }).nullable(),
    orderCancelUserErrors: z.array(
      z.object({ code: z.string().nullable(), message: z.string() }),
    ),
  }),
});

/** Whether an order is cancelled and by whom, and whether its money is back. */
export const CANCELLATION = `query Cancellation($id: ID!) {
  order(id: $id) {
    cancelledAt
    cancellation { staffNote }
    totalRefundedSet { shopMoney { amount } }
    transactions(first: ${most.payments}) {
      kind status amountSet { shopMoney { amount } }
    }
    fulfillments(first: ${most.parcels}) { status }
    refunds(first: ${most.refunds}) {
      transactions(first: ${most.refundPayments}) {
        nodes { kind status amountSet { shopMoney { amount } } }
      }
    }
  }
}`;
const Moved = z.object({
  kind: z.string(),
  status: z.string(),
  amountSet: Money,
});
const Cancelled = z.object({
  cancelledAt: z.string().nullable(),
  cancellation: z.object({ staffNote: z.string().nullable() }).nullable(),
  totalRefundedSet: Money,
  transactions: z.array(Moved),
  fulfillments: z.array(z.object({ status: z.string() })),
  refunds: z.array(z.object({ transactions: nodes(Moved) })),
});
export type Cancelled = z.infer<typeof Cancelled>;
export const Cancellation = z.object({ order: Cancelled.nullable() });

/** What was done to an order, to find in it what we did. */
export const ACTED = `query Acted($id: ID!) {
  order(id: $id) {
    refunds(first: ${most.refunds}) {
      id processedAt note
      totalRefundedSet { shopMoney { amount } }
      transactions(first: ${most.refundPayments}) {
        nodes { kind status amountSet { shopMoney { amount } } }
      }
      refundLineItems(first: ${most.refundLines}) { nodes { quantity lineItem { id } } }
    }
  }
}`;
export const Acted = z.object({
  order: z
    .object({
      refunds: z.array(
        z.object({
          id: Id,
          processedAt: z.string(),
          note: z.string().nullable(),
          totalRefundedSet: Money,
          transactions: nodes(
            z.object({
              kind: z.string(),
              status: z.string(),
              amountSet: Money,
            }),
          ),
          refundLineItems: nodes(
            z.object({ quantity: z.number(), lineItem: z.object({ id: Id }) }),
          ),
        }),
      ),
    })
    .nullable(),
});
