import { randomUUID } from "node:crypto";
import { eq, lt, sql, TransactionRollbackError } from "drizzle-orm";
import { rateLimit } from "@/db/auth-schema";
import { authDb, authTransaction } from "@/db/client";
import { dropData } from "./log";

// Counts beside those of the sign-in library, in its table. Each stretch of
// time has a row of its own, so nothing has to be set back to zero. The library
// deletes a row 24 hours after its `last_request`, its longest window. So a
// `windowMs` above a day is not safe: its count could be deleted halfway.

const rowKey = (key: string, windowMs: number, now: Date) =>
  `${key}:${Math.floor(+now / windowMs)}`;

/** Takes a place under each of these, or none at all. False when one is full. */
export function takePlaces(
  places: { key: string; most: number }[],
  windowMs: number,
  now = new Date(),
): Promise<boolean> {
  // Always in the same order, or two calls could each hold the row that the
  // other waits for.
  const inOrder = places
    .map(({ key, most }) => ({ key: rowKey(key, windowMs, now), most }))
    .sort((a, b) => (a.key < b.key ? -1 : 1));
  return authTransaction(async (tx) => {
    for (const { key, most } of inOrder) {
      const taken = await tx
        .insert(rateLimit)
        .values({ id: randomUUID(), key, count: 1, lastRequest: +now })
        .onConflictDoUpdate({
          target: rateLimit.key,
          set: { count: sql`${rateLimit.count} + 1`, lastRequest: +now },
          setWhere: lt(rateLimit.count, most),
        })
        .returning({ id: rateLimit.id });
      if (!taken.length) tx.rollback();
    }
    return true;
  }).catch((e) => {
    if (e instanceof TransactionRollbackError) return false;
    return dropData(e);
  });
}

/** Gives back every place taken under this key in the stretch of now. */
export async function clearPlaces(
  key: string,
  windowMs: number,
  now = new Date(),
): Promise<void> {
  await authDb
    .delete(rateLimit)
    .where(eq(rateLimit.key, rowKey(key, windowMs, now)))
    .catch(dropData);
}
