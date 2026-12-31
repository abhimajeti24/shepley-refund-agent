import { and, eq, sql } from "drizzle-orm";
import { type AuthTx, allowanceTransaction } from "@/db/client";
import { aiMonths } from "@/db/schema";
import { dropData } from "@/lib/log";
import { siteStopped } from "@/shop/site-stop";
import { limitsMicros } from "./cost";

/** Why no call may be made now. */
export type Full = "shop_full" | "site_full" | "stopped";

/** Waits for a lock, but not for ever: a server that hangs can hold one. */
const transaction = <T>(work: (tx: AuthTx) => Promise<T>) =>
  allowanceTransaction(async (tx) => {
    await tx.execute(sql`select set_config('lock_timeout', '5000', true)`);
    return work(tx);
  }).catch(dropData);

/**
 * Books the most a call can cost, before it is sent. Gives the month it was
 * booked in, for `settle`, or why the call may not be made: then nothing was
 * booked.
 */
export async function book(
  workspaceId: string,
  micros: number,
  now: Date,
): Promise<{ month: string } | Full> {
  if (!Number.isSafeInteger(micros) || micros < 0)
    throw new Error("Not an amount to book");
  const month = now.toISOString().slice(0, 7);
  return transaction(async (tx) => {
    // One lock for the whole site, on every server, as one limit is for all shops.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('ai_months'))`);
    if (await siteStopped(tx)) return "stopped";
    const rows = await tx
      .select()
      .from(aiMonths)
      .where(eq(aiMonths.month, month));
    const shop = rows.find((r) => r.workspaceId === workspaceId);
    const site = rows.reduce((sum, r) => sum + r.bookedMicros, 0);
    if ((shop?.bookedMicros ?? 0) + micros > limitsMicros.shop)
      return "shop_full";
    if (site + micros > limitsMicros.site) return "site_full";
    // Added to what is there and not to what was read: `settle` takes no lock.
    await tx
      .insert(aiMonths)
      .values({ workspaceId, month, bookedMicros: micros })
      .onConflictDoUpdate({
        target: [aiMonths.workspaceId, aiMonths.month],
        set: { bookedMicros: sql`${aiMonths.bookedMicros} + ${micros}` },
      });
    return { month };
  });
}

/**
 * Puts what a call did cost in the place of what was booked for it, also when
 * that is more. Tried once more, but only if the first try surely changed
 * nothing: given back twice, the row would hold less than was spent.
 */
export async function settle(
  workspaceId: string,
  month: string,
  booked: number,
  cost: number,
): Promise<void> {
  let written = false;
  const write = () =>
    transaction(async (tx) => {
      await tx
        .update(aiMonths)
        .set({
          bookedMicros: sql`greatest(0, ${aiMonths.bookedMicros} + ${cost - booked}::bigint)`,
        })
        .where(
          and(eq(aiMonths.workspaceId, workspaceId), eq(aiMonths.month, month)),
        );
      written = true;
    });
  await write().catch((e) => {
    if (written) throw e;
    return write();
  });
}
