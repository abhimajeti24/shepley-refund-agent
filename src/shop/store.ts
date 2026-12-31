import type { Tx } from "@/db/client";
import { stores } from "@/db/schema";

export type Currency = "USD" | "INR";
export type StoreState = "new" | "connected" | "lost" | "removed";
export type Store = {
  address: string;
  state: StoreState;
  currency: Currency | null;
  /** The shop's own, from Shopify and made plain. Null until it is connected anew. */
  name: string | null;
  policyConfirmedAt: Date | null;
  /** The id of who did, by saving a version of it or by saying yes to it. */
  policyConfirmedBy: string | null;
};

/** The Shopify store of this workspace, or null for a sample shop. */
export async function storeOf(tx: Tx): Promise<Store | null> {
  const [row] = await tx
    // Each by name: the app may not read those of the tokens, so asking for all
    // of them is refused.
    .select({
      address: stores.address,
      currency: stores.currency,
      name: stores.name,
      policyConfirmedAt: stores.policyConfirmedAt,
      policyConfirmedBy: stores.policyConfirmedBy,
      connectedAt: stores.connectedAt,
      lostAt: stores.lostAt,
      removedAt: stores.removedAt,
    })
    .from(stores);
  if (!row) return null;
  const { connectedAt, lostAt, removedAt, ...store } = row;
  const state = removedAt
    ? "removed"
    : lostAt
      ? "lost"
      : connectedAt
        ? "connected"
        : "new";
  return { ...store, state };
}

/** What this store sells in. Dollars in a sample shop, and until a store is connected. */
export const currencyIn = (store: Pick<Store, "currency"> | null): Currency =>
  store?.currency ?? "USD";
/** What every amount of this workspace is in. */
export const currencyOf = async (tx: Tx): Promise<Currency> =>
  currencyIn(await storeOf(tx));

/** Throws in the workspace of a store. Nothing made up may get into one. */
export async function sampleShopOnly(tx: Tx): Promise<void> {
  if (await storeOf(tx))
    throw new Error("This workspace has a store, so it gets no samples");
}
