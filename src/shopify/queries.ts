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
