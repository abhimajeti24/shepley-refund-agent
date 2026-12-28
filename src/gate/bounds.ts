import type { Currency } from "@/shop/store";

/** The most each limit may be set to. The screen and the server read them here. */
export function most(currency: Currency) {
  // About what the dollar amounts are worth.
  const times = currency === "INR" ? 100 : 1;
  return {
    /** For one action, in cents: a slip of the finger is caught. */
    actionCents: 1_000_000 * times,
    /** For the whole shop in a day, in cents. */
    dayCents: 10_000_000 * times,
    /** Actions for one customer. */
    customerActions: 100,
  };
}
