import { randomUUID } from "node:crypto";
import { once } from "node:events";
import {
  and,
  asc,
  eq,
  isNotNull,
  isNull,
  lt,
  notInArray,
  type SQL,
  sql,
} from "drizzle-orm";
import { forgetApps } from "@/connect/clear";
import { authDb, withWorkspace } from "@/db/client";
import { cases, stores } from "@/db/schema";
import { startCase } from "@/flows/start";
import { finishClosing, runLeft, sweep } from "@/leaving/close";
import { notSince } from "@/lib/counted";
import { dropData, logKind } from "@/lib/log";
import { asking } from "@/shopify/access";
import { ShopifyFrozen, ShopifyGone } from "@/shopify/calls";
import { tellLost, untold } from "@/shopify/lost";
import { STILL, Still } from "@/shopify/queries";
import { ENDED, hoursAgo, isDue } from "./due";

const HOUR = 3_600_000;

/**
 * What has to be done every day, whether anybody opens the app or not: finish
 * the deletions that were begun, delete the words of customers that are no longer
 * needed, start the cases whose run never started, tell the admins of a store that
 * lost its access and were not told, and ask each store whether it still lets
 * Shepley in. Also what AI apps left that nobody needs any more.
 *
 * It takes no more than `seconds`. Each part has its own end, so one that hangs
 * leaves the others their time, and what fails is counted and stops nothing else.
 * Nothing is remembered from one day to the next: each looks for what is left.
 * Whoever calls it twice within an hour gets nothing done the second time, as the
 * only guard of its address is that it is not known to the web.
 */
export async function daily(now: Date, seconds = 240) {
  const did = {
    finished: 0,
    blanked: 0,
    started: 0,
    asked: 0,
    /** Of those that were asked: they answered that Shopify has frozen them. */
    frozen: 0,
    failed: 0,
  };
  if (!(await notSince("daily", HOUR, now))) {
    console.log("daily: ran in the last hour");
    return did;
  }
  const began = Date.now();
  const failed = (e: unknown) => {
    did.failed++;
    logKind("daily", e);
  };
  /**
   * Does this until so much of the time is gone. Then nobody waits for it any more,
   * and the log says by its name what was too slow.
   */
  const part = async (
    name: string,
    share: number,
    work: (end: AbortSignal) => Promise<void>,
  ) => {
    const left = began + share * seconds * 1_000 - Date.now();
    const end = AbortSignal.timeout(Math.max(0, left));
    const over = once(end, "abort").then(() => {
      throw new Error(`${name} ran out of time`);
    });
    await Promise.race([work(end), over]).catch(failed);
  };
  /** One after another. One that fails stops no other. */
  const each = async <T>(
    all: Iterable<T>,
    end: AbortSignal,
    work: (one: T) => Promise<void>,
  ) => {
    for (const one of all) {
      if (end.aborted) return;
      await work(one).catch(failed);
    }
  };

  await part("finishing deletions", 0.25, async (end) => {
    const stuck = new Set<string>();
    for (;;) {
      const before = stuck.size;
      const finished = await sweep(now, stuck);
      did.finished += finished;
      did.failed += stuck.size - before;
      if (end.aborted || (!finished && stuck.size === before)) return;
    }
  });

  await part("clearing up after AI apps", 0.3, () => forgetApps(now));

  // The words go first and the runs after them: a host that does not answer must
  // not hold up what is in our own hands. A run that still goes can store nothing
  // in a blanked case, and ends.
  const runs = randomUUID();
  await part("blanking", 0.5, async (end) =>
    each(await shops(), end, async (shop) => {
      const due = await withWorkspace(shop, (tx) =>
        tx
          .select({ id: cases.id })
          .from(cases)
          .where(isDue(tx))
          .orderBy(asc(cases.createdAt)),
      );
      await each(due, end, async ({ id }) => {
        if (await blank(shop, id, runs)) did.blanked++;
      });
    }),
  );
  await part("deleting runs", 0.6, () => finishClosing(runs));

  // After the ones of stores that left, which are nobody's to work on. In another
  // order each day: one that can never be started takes seconds, and must not
  // hold up the others day after day.
  await part("starting cases", 0.75, async (end) =>
    each(await shops(undefined, sql`random()`), end, async (shop) => {
      const stuck = await withWorkspace(shop, (tx) =>
        tx
          .select({ id: cases.id })
          .from(cases)
          .where(
            and(
              eq(cases.state, "working"),
              isNull(cases.runId),
              lt(cases.createdAt, hoursAgo(1 / 6)),
            ),
          )
          .orderBy(sql`random()`),
      );
      await each(stuck, end, async ({ id }) => {
        await startCase(shop, id, true);
        did.started++;
      });
    }),
  );

  // Whoever sees a loss tells them at once. This is for a mail that failed, and
  // for a server that stopped before it.
  await part("telling of lost access", 0.8, async (end) =>
    each(await shops(untold()), end, (shop) => tellLost(shop)),
  );

  // Last, as it waits for Shopify. Nothing is asked for but an answer: `asking`
  // writes down when the access is gone.
  // ponytail: two at once, as many as may renew their access at the same time,
  // and each has 8 seconds. About fifteen that hang use up the time of this part,
  // and are the first again tomorrow. If that happens, write down when each was
  // asked.
  await part("asking the stores", 1, async (end) => {
    const line = (await shops(isNotNull(stores.accessToken))).values();
    const ask = async (shop: string) => {
      await asking(shop, end)(STILL, {}, Still).catch((e) => {
        // A no is an answer too.
        if (e instanceof ShopifyFrozen) did.frozen++;
        else if (!(e instanceof ShopifyGone)) throw e;
      });
      did.asked++;
    };
    await Promise.all([each(line, end, ask), each(line, end, ask)]);
  });

  const said = Object.entries(did).map(([what, count]) => `${count} ${what}`);
  console.log(`daily: ${said.join(", ")}`);
  return did;
}

/** The workspaces with a store. By itself, the one whose access was renewed longest ago first. */
const shops = async (
  which?: SQL,
  first = asc(stores.accessUntil),
): Promise<string[]> => {
  const found = await authDb
    .select({ id: stores.workspaceId })
    .from(stores)
    .where(which)
    .orderBy(first, asc(stores.workspaceId))
    .catch(dropData);
  return found.map(({ id }) => id);
};

/**
 * Deletes what one case holds of its customer, all of it or nothing, and writes
 * its run down under `runs`. False when it is not due any more.
 */
const blank = (shop: string, caseId: string, runs: string): Promise<boolean> =>
  withWorkspace(shop, async (tx) => {
    // Whoever works on the case has it for a moment. Tomorrow is another day.
    await tx.execute(sql`select set_config('lock_timeout', '5000', true)`);
    const [found] = await tx
      .select({ runId: cases.runId })
      .from(cases)
      .where(and(eq(cases.id, caseId), isDue(tx)))
      .for("update");
    if (!found) return false;
    // Only a store that left has any that are open.
    await tx
      .update(cases)
      .set({ state: "taken_over" })
      .where(and(eq(cases.id, caseId), notInArray(cases.state, [...ENDED])));
    const { rows } = await tx.execute<{ done: boolean }>(
      sql`select blank_case(${caseId}) as done`,
    );
    // It says no more than that. A case that is due, and of which it finds
    // nothing, must not pass for one that is done.
    if (!rows[0].done)
      throw new Error("nothing was deleted of a case that is due");
    // Before the end of the transaction: no case is blanked whose run is not
    // written down.
    await runLeft(runs, { caseId, runId: found.runId });
    return true;
  });
