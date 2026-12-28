import type { Store } from "@/shop/store";
import { tryCopy } from "@/shopify/copy";
import type { AskDetail } from "./queries";

/** How old a copy may be that a person decides from. The page asks every 3 s. */
const RECENT = 60_000;
/** How long the page waits for Shopify before it shows what there is. */
const PATIENCE = 8_000;

const sentences = {
  down: "Shopify didn't answer, so the order below may be out of date.",
  gone: "Shopify no longer lets Shepley in. The order below is from the last copy.",
};

/**
 * The last try for each case somebody looked at: a copy that failed leaves no
 * time in the database.
 * ponytail: in the memory of this server, so another instance tries once more.
 * A column on the case is the way out if Shopify minds.
 */
const tries = new Map<string, { at: number; ended: Promise<string> }>();

function copyToShow(workspaceId: string, caseId: string): Promise<string> {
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
 * What a page of a question shows, read once more when the order had to be
 * copied first, and with `stale`: what to say when it could not be.
 */
export async function onFreshOrder<
  T extends { detail: AskDetail | null; store: Store | null },
>(
  workspaceId: string,
  read: () => Promise<T>,
): Promise<T & { stale: string | null }> {
  const found = await read();
  const { detail, store } = found;
  // Of a sender without a customer no copy leaves a time, so each would be old.
  if (
    !store ||
    !detail?.open ||
    !detail.customerId ||
    Date.now() - +(detail.copiedAt ?? 0) < RECENT
  )
    return { ...found, stale: null };
  const ended = await copyToShow(workspaceId, detail.ask.caseId);
  if (ended !== "down" && ended !== "gone")
    return { ...(await read()), stale: null };
  const shows = detail.order || detail.orders.length > 0;
  return { ...found, stale: shows ? sentences[ended] : null };
}
