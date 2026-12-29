// What the staff of a connected store do in Shopify themselves, and then say so.
// A browser asks this too, so nothing here may reach the database.
import type { Proposal } from "./actions";

type ByHand = "store_credit" | "replacement" | "return_label";

/**
 * Whether Shepley cannot do this in Shopify, so that staff do. Whoever lets a
 * person approve it, checks it or carries it out in a store asks here, so that
 * they never differ.
 */
export const doneByHand = (action: Proposal["action"]): action is ByHand =>
  action === "store_credit" ||
  action === "replacement" ||
  action === "return_label";

/** What stands above the button that says it is done. */
export const firstInShopify = (
  action: ByHand,
  amount: string,
  /** Somebody said so before, and then it did not close the case. */
  again: boolean,
  /** Something else of the case may be open, and then it stays open too. */
  beside = false,
) =>
  `${
    {
      store_credit: `Give ${amount} in store credit`,
      replacement: "Send it again",
      return_label: "Make the return label",
    }[action]
  } in Shopify first${again ? ", if you haven't yet" : ""}. Then press this. ${beside ? "Once nothing else of the case is open, it" : "It"} closes the case and releases the reply.`;
