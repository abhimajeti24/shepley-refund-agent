import type { Store } from "@/shop/store";
import { RECENT, tryCopy } from "@/shopify/copy";
import { type AskDetail, noneInStore } from "./queries";

/** How long the page waits for Shopify before it shows what there is. */
const PATIENCE = 8_000;

const sentences = {
  down: "The orders could not be copied from Shopify, so the order below may be out of date.",
  gone: "Shopify no longer lets Shepley in. The order below is from the last copy.",
};

/**
 * The last try for each case somebody looked at: a copy that failed leaves no
 * time in the database.
 * ponytail: in the memory of this server, so another instance tries once more.
 * A column on the case is the way out if Shopify minds.
 */
const tries = new Map<string, { at: number; ended: Promise<string> }>();

export function copyToShow(
  workspaceId: string,
  caseId: string,
): Promise<string> {
  const now = Date.now();
  for (const [key, { at }] of tries) if (now - at >= RECENT) tries.delete(key);
  const key = `${workspaceId} ${caseId}`;
  const last = tries.get(key);
  // Whoever looks meanwhile waits for the same try.
  if (last) return last.ended;
  const ended = tryCopy(workspaceId, caseId, RECENT, PATIENCE);
  tries.set(key, { at: now, ended });
  // Our own database was away, which says nothing of Shopify: not kept.
  ended.catch(() => tries.delete(key));
  return ended;
}

/**
 * What a page of a question shows, read once more when the orders had to be
 * copied first, and with `stale`: what to say when they could not be.
 */
export async function onFreshOrder<
  T extends { detail: AskDetail | null; store: Store | null },
>(
  workspaceId: string,
  read: () => Promise<T>,
): Promise<T & { stale: string | null }> {
  const found = await read();
  const { detail, store } = found;
  if (!store || !detail?.open) return { ...found, stale: null };
  // Of a sender without a customer no copy leaves a time, so each would be old.
  // Once Shopify has said that it knows nobody, the page leaves it at that.
  const old =
    detail.customerId !== null &&
    Date.now() - +(detail.copiedAt ?? 0) >= RECENT;
  if (!old && !detail.unasked) return { ...found, stale: null };
  /** With this sentence in the form, where it says why there is no order. */
  const because = (of: T, noOrder: string) => ({
    ...of,
    detail: of.detail && {
      ...of.detail,
      noOrder: of.detail.noOrder && noOrder,
    },
  });
  const ended = await copyToShow(workspaceId, detail.ask.caseId);
  if (ended !== "down" && ended !== "gone") {
    const now = await read();
    // It was asked by now, which nothing but this try knows. A customer who is
    // known has a copy, made up to a minute before the case.
    const nobody = now.detail?.unasked && now.detail.customerId === null;
    return {
      ...(nobody ? because(now, noneInStore.nobody) : now),
      stale: null,
    };
  }
  if (detail.order || detail.orders.length)
    return { ...found, stale: sentences[ended] };
  // A draft without an order needs none, so nothing is said of any.
  if (!detail.unasked && !detail.noOrder) return { ...found, stale: null };
  const stale = noneInStore[ended];
  return { ...because(found, stale), stale };
}
