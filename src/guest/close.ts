import { and, asc, eq, lt, ne } from "drizzle-orm";
import { createHook, sleep } from "workflow";
import { organization, user } from "@/db/auth-schema";
import { authDb, authTransaction, type Tx, withWorkspace } from "@/db/client";
import { asks, cases, proposals } from "@/db/schema";
import { wake } from "@/flows/wake";
import { dropData, logError } from "@/lib/log";
import { guestLimits } from "./limits";

// What this file exports besides the workflow is marked as a step, so that the
// database stays out of the workflow's bundle. Called from anywhere else, a step
// is a plain function.

/** Closes a guest shop when its time is up, or ends when it was closed before. */
export async function closeFlow(userId: string, at: Date): Promise<void> {
  "use workflow";
  const closed = createHook<Record<string, never>>({
    token: `close:${userId}`,
  });
  await Promise.race([sleep(at), closed]);
  // Before the step, so that its own wake finds nobody here.
  closed.dispose();
  await closeShop(userId);
}

/**
 * Deletes a guest and their shop with everything in it, and ends the runs that
 * wait there. Does nothing unless the user is a guest, so it is safe to repeat.
 */
export async function closeShop(userId: string): Promise<void> {
  "use step";
  const waiting = await deleteShop(userId)
    .catch((e) => {
      // Someone was answering: they held the case and needed the shop's row,
      // this held that row and needed the case, so Postgres stopped this one.
      if (e.cause?.code !== "40P01") throw e;
      return deleteShop(userId);
    })
    .catch(dropData);
  // Each run finds its shop gone and ends. The tokens went with the shop, so a
  // wake that fails must not keep the others from theirs.
  await Promise.all(
    waiting.map((token) =>
      wake(token).catch((e) => logError("closing a guest shop", e)),
    ),
  );
}

/** Gives the hooks to wake, once the shop is gone. */
const deleteShop = (userId: string) =>
  authTransaction(async (tx) => {
    const [found] = await tx
      .select({ id: user.id })
      .from(user)
      .where(and(eq(user.id, userId), eq(user.guest, true)));
    if (!found) return [];
    // The shop made for them has their id. Whatever else they are a member of
    // by now is not touched.
    const shop = userId;
    const hooks = [`close:${userId}`];
    // No new ask can be stored from here on: its foreign key needs this row.
    const [there] = await tx
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, shop))
      .for("update");
    if (there) {
      hooks.push(...(await withWorkspace(shop, hooksIn)));
      await tx.delete(organization).where(eq(organization.id, shop));
    }
    await tx.delete(user).where(eq(user.id, userId));
    return hooks;
  });

/**
 * Every hook a run of this shop can be waiting on. Answered asks too: the wake
 * after an answer can be lost, and once the shop is gone nobody can answer
 * again. The rest find no run, which is quiet. Only a closed case is surely
 * past them all.
 */
async function hooksIn(tx: Tx): Promise<string[]> {
  const asked = await tx
    .select({ id: asks.id })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .where(ne(cases.state, "closed"));
  const proposed = await tx
    .select({ id: proposals.id })
    .from(proposals)
    .innerJoin(cases, eq(cases.id, proposals.caseId))
    .where(ne(cases.state, "closed"));
  return [
    ...asked.map(({ id }) => `ask:${id}`),
    ...proposed.map(({ id }) => `resume:${id}`),
  ];
}

/** Closes shops that outlived their own run by an hour. The next press does the rest. */
export async function sweep(now: Date): Promise<void> {
  "use step";
  const before = new Date(now.getTime() - (guestLimits.hours + 1) * 3_600_000);
  const late = await authDb
    .select({ id: user.id })
    .from(user)
    .where(and(eq(user.guest, true), lt(user.createdAt, before)))
    .orderBy(asc(user.createdAt))
    .limit(5);
  for (const { id } of late)
    await closeShop(id).catch((e) => logError("closing a guest shop", e));
}
