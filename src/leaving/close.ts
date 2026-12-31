import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, lt, ne, notInArray, sql } from "drizzle-orm";
import { createHook, RetryableError, sleep } from "workflow";
import { deleteRuns, getHookByToken, getRun, start } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { billing, ENDED } from "@/billing/razorpay";
import {
  closing,
  former,
  invitation,
  invite,
  member,
  oauthConsent,
  organization,
  session,
  subscription,
  user,
  verification,
} from "@/db/auth-schema";
import {
  type AuthTx,
  authDb,
  authTransaction,
  type Tx,
  withWorkspace,
} from "@/db/client";
import { asks, cases, proposals, stores } from "@/db/schema";
import { wake } from "@/flows/wake";
import { guestLimits } from "@/guest/limits";
import { paymentsAre } from "@/lib/env";
import { dropData, logError } from "@/lib/log";

// What this file exports besides the workflows is marked as a step, so that the
// database stays out of the workflows' bundle. Called from anywhere else, a step
// is a plain function.
//
// A shop is deleted in one transaction, and what the host still has of it is
// not: its runs wait on hooks, and keep what they stored. Nor is what Razorpay
// has: a subscription that goes on. So that transaction writes all of it down
// in `closing`. A row there is work that is left, and whoever finds it may do
// all of it again.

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
 * wait there. Does nothing unless the user is a guest, so it is safe to repeat:
 * after a crash the next call wakes whom this one did not. Their runs store
 * nothing past their end, so there is nothing else to do.
 */
export async function closeShop(userId: string): Promise<void> {
  "use step";
  await oncePastDeadlock(() => deleteGuest(userId));
  const left = await leftOf(userId);
  if (!left) return;
  await wakeAll(left.hooks);
  await forget(userId, left);
}

/**
 * Deletes a person and, for an admin, their workspace with everyone's work in
 * it. The other people in it keep their accounts. `workspaceId` is the one they
 * were shown, or null when they were told they have none: "changed", with
 * nothing deleted, when that is no longer so. "left" also when they were gone
 * before. The rest is finished by `finishFlow`. Whether they may ask for this is
 * for the caller to know.
 */
export async function leave(
  userId: string,
  workspaceId: string | null,
): Promise<"left" | "forbidden" | "changed"> {
  "use step";
  const done = await oncePastDeadlock(() => deletePerson(userId, workspaceId));
  if (done === "forbidden" || done === "changed") return done;
  if (done)
    // They are gone, whatever becomes of this: then the sweep does the rest.
    await start(finishFlow, [done.left], { experimental_retention: 0 }).catch(
      (e) => logError("finishing a deletion", e),
    );
  return "left";
}

/**
 * An admin takes somebody out of the workspace of a store. Their account goes
 * too: nobody is in two workspaces, a unique index holds that. "gone" also for
 * whoever is in another one, whose rows are not even locked.
 */
export async function removeMember(
  by: Member,
  userId: string,
): Promise<"ok" | "forbidden" | "last_admin" | "gone"> {
  "use step";
  if (!hasRole(by.role, "admin")) return "forbidden";
  return oncePastDeadlock(() =>
    authTransaction(async (tx) => {
      const there = await tx
        .select({ id: member.id })
        .from(member)
        .where(
          and(
            eq(member.organizationId, by.workspaceId),
            eq(member.userId, userId),
          ),
        );
      const person = there.length ? await lockPerson(tx, userId) : undefined;
      return person ? takeOut(tx, person, by.workspaceId, by.userId) : "gone";
    }),
  );
}

/**
 * Someone deletes their account, and the workspace of the store stays with all
 * that is in it. "ok" also when they were gone before.
 */
export async function leaveAlone(userId: string): Promise<"ok" | "last_admin"> {
  "use step";
  return oncePastDeadlock(() =>
    authTransaction(async (tx) => {
      const person = await lockPerson(tx, userId);
      if (!person) return "ok";
      const [theirs] = await tx
        .select({ shop: member.organizationId })
        .from(member)
        .where(eq(member.userId, userId));
      const done = theirs ? await takeOut(tx, person, theirs.shop) : "gone";
      if (done === "forbidden") throw new Error("leaveAlone: no store");
      if (done === "last_admin") return done;
      // The workspace went first, or they never had one.
      if (done === "gone") await deleteAccount(tx, person);
      return "ok";
    }),
  );
}

/**
 * Ends the runs of a deleted workspace, and then deletes what they stored and
 * cancels its subscription.
 */
export async function finishFlow(id: string): Promise<void> {
  "use workflow";
  // Only a head start for the runs: the last step wakes them all again.
  await wakeStep(id).catch(() => {});
  // A woken run needs a moment to see that its shop is gone, and to end.
  await sleep("1m");
  await finishClosing(id);
}

async function wakeStep(id: string) {
  "use step";
  await wakeAll((await leftOf(id))?.hooks ?? []);
}

/**
 * Does all that is left of a deletion, and then forgets it. What `runLeft` adds
 * meanwhile stays written down, and the next sweep does all of it again. A run
 * that still goes is cancelled: its shop is gone, or its customer's words are, so
 * it has nothing to finish.
 */
export async function finishClosing(id: string): Promise<void> {
  "use step";
  const left = await leftOf(id);
  if (!left) return;
  // One that fails must not keep the others' data: all are tried first. A wake
  // that failed counts too, since a run nobody wrote down has only its hook.
  const failed: unknown[] = [];
  const live = paymentsAre() === "live";
  // First, as it costs money. One that ended meanwhile is no error.
  if (left.subscriptionId && left.subscriptionLive === live)
    await billing
      .cancel(left.subscriptionId, "now")
      .then(({ status }) => {
        // Nobody else has its id.
        if (!ENDED.includes(status))
          throw new Error(
            "Razorpay answered, and the subscription did not end",
          );
      })
      .catch((e) => failed.push(e));
  // Somebody pays for it each month, and these keys cannot cancel it. So it stays
  // written down, and fails each day, until the live keys are back.
  else if (left.subscriptionId && left.subscriptionLive)
    failed.push(
      new Error("a live subscription waits for the live keys to be cancelled"),
    );
  await wakeAll(left.hooks).catch((e) => failed.push(e));
  const found = await unwritten(left.hooks, failed);
  await erase([...left.runIds, ...found], failed);
  if (failed.length) throw toThrow(failed);
  await forget(id, left);
  // Last, so that a deletion that is tried again says it once.
  if (left.subscriptionId && !left.subscriptionLive && live) testLeft();
}

/**
 * One of the test goes on at Razorpay, which costs nobody anything. Live keys
 * would get a no for ever, so nobody asks, and the deletion does not wait. Nor
 * does it for one beside a live one: only that one is written down.
 */
const testLeft = () =>
  logError(
    "finishing a deletion",
    new Error(
      "a subscription of the test was not cancelled, and nobody pays for it",
    ),
  );

/**
 * Closes guest shops that outlived their own run by an hour, and finishes the
 * deletions of an hour ago whose own run did not: five of each, the oldest
 * first. Says how many it did. The next press does the rest, or `daily`, which
 * calls this until nothing is left. One that fails goes to the back and has to
 * wait an hour: some can never be finished, and those must not hold up the
 * others. For the same reason whoever calls again hands on the ids in `failed`.
 */
export async function sweep(
  now: Date,
  failed = new Set<string>(),
): Promise<number> {
  "use step";
  const hoursAgo = (hours: number) => new Date(+now - hours * 3_600_000);
  let done = 0;
  const attempt = async (
    id: string,
    what: string,
    work: () => Promise<boolean>,
  ) => {
    try {
      if (await work()) done++;
    } catch (e) {
      failed.add(id);
      logError(what, e);
    }
  };
  const late = await authDb
    .select({ id: user.id })
    .from(user)
    .where(
      and(
        eq(user.guest, true),
        lt(user.createdAt, hoursAgo(guestLimits.hours + 1)),
        notInArray(user.id, [...failed]),
      ),
    )
    .orderBy(asc(user.createdAt))
    .limit(5);
  for (const { id } of late)
    await attempt(id, "closing a guest shop", () =>
      closeShop(id).then(() => true),
    );
  const unfinished = await authDb
    .select({ id: closing.id })
    .from(closing)
    .where(lt(closing.triedAt, hoursAgo(1)))
    .orderBy(asc(closing.triedAt))
    .limit(5);
  // Of two sweeps at once, one gets it: the other finds it taken just now.
  const take = async (id: string) => {
    const taken = await authDb
      .update(closing)
      .set({ triedAt: now })
      .where(and(eq(closing.id, id), lt(closing.triedAt, hoursAgo(1))))
      .returning({ id: closing.id });
    if (taken.length) await finishClosing(id);
    return taken.length > 0;
  };
  for (const { id } of unfinished)
    await attempt(id, "finishing a deletion", () => take(id));
  return done;
}

/**
 * Writes down, under this id, the run of a case whose customer's words are being
 * deleted: the host can have them too. `finishClosing` with the same id then
 * ends and deletes all of them, or a sweep does.
 */
export async function runLeft(
  id: string,
  { caseId, runId }: { caseId: string; runId: string | null },
): Promise<void> {
  "use step";
  await authDb
    .insert(closing)
    .values({
      id,
      hooks: runId ? [] : [`case:${caseId}`],
      runIds: runId ? [runId] : [],
    })
    .onConflictDoUpdate({
      target: closing.id,
      set: {
        hooks: sql`${closing.hooks} || excluded.hooks`,
        runIds: sql`${closing.runIds} || excluded.run_ids`,
      },
    })
    .catch(dropData);
}

/**
 * Two held what the other needed, so Postgres stopped this one. Then it is tried
 * once more. Whoever deletes a shop meets somebody who answers: they hold the
 * case and need the shop's row. Whoever deletes their account without a workspace
 * meets themselves opening the one of a store: `openStore` holds their invitation
 * and needs their own row, and here it is the other way round.
 */
const oncePastDeadlock = <T>(fn: () => Promise<T>) =>
  fn()
    .catch((e) => {
      if (e.cause?.code !== "40P01") throw e;
      return fn();
    })
    .catch(dropData);

/** Two at once wait for each other here, and the second finds nobody. */
const lockPerson = async (tx: AuthTx, userId: string) => {
  const [found] = await tx
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      guest: user.guest,
    })
    .from(user)
    .where(eq(user.id, userId))
    .for("update");
  return found;
};

/** No new case or ask can be stored from here on: its foreign key needs this row. */
const lockShop = async (tx: AuthTx, shop: string) => {
  const found = await tx
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, shop))
    .for("update");
  return found.length > 0;
};

/**
 * Deletes the account of someone in this shop, whose own row is locked. The
 * shop's row comes next, as wherever a shop is deleted, and lets one do this at a
 * time. So who is in and who is an admin is read behind that wait, and stays so.
 */
async function takeOut(
  tx: AuthTx,
  person: { id: string; name: string; email: string },
  shop: string,
  /** Who asks for it, unless it is their own account. */
  by?: string,
): Promise<"ok" | "forbidden" | "last_admin" | "gone"> {
  await lockShop(tx, shop);
  const people = await tx
    .select({ userId: member.userId, role: member.role })
    .from(member)
    .where(eq(member.organizationId, shop))
    .orderBy(asc(member.id))
    .for("update");
  const roleOf = (id: string) => people.find((p) => p.userId === id)?.role;
  if (by !== undefined && roleOf(by) !== "admin") return "forbidden";
  const role = roleOf(person.id);
  if (!role) return "gone";
  // A sample shop has one person, and keeps no names.
  const store = await tx
    .select({ id: stores.workspaceId })
    .from(stores)
    .where(eq(stores.workspaceId, shop));
  if (!store.length) return "forbidden";
  if (role === "admin" && people.filter((p) => p.role === role).length === 1)
    return "last_admin";
  await tx.insert(former).values({
    organizationId: shop,
    userId: person.id,
    name: person.name,
    email: person.email,
  });
  await deleteAccount(tx, person);
  return "ok";
}

const deleteGuest = (userId: string) =>
  authTransaction(async (tx) => {
    const guest = await lockPerson(tx, userId);
    if (!guest?.guest) return;
    // The shop made for them has their id. Whatever else they are a member of
    // by now is not touched.
    const shop = (await lockShop(tx, userId)) ? userId : null;
    // Under their id, so that the next `closeShop` for them finds it.
    await deleteAll(tx, userId, guest, shop, [`close:${userId}`]);
  });

/** Gives the id under which it is written down what is left, if anything is. */
const deletePerson = (userId: string, shown: string | null) =>
  authTransaction(async (tx) => {
    const person = await lockPerson(tx, userId);
    if (!person) return null;
    const theirs = tx
      .select({ shop: member.organizationId, role: member.role })
      .from(member)
      .where(eq(member.userId, userId));
    // Shop before member, the order in which deleting a shop takes them. So the
    // role is read again after the wait: it may have changed, or gone with a
    // shop that another admin deleted. No new one can come: that needs the
    // person's row.
    const [before] = await theirs;
    if (before) await lockShop(tx, before.shop);
    const [now] = await theirs.for("update");
    const shop = now?.shop ?? null;
    if (shop !== shown) return "changed" as const;
    if (now && now.role !== "admin") return "forbidden" as const;
    // An id of its own: it says nothing about them, and no call for a guest
    // can take it.
    const left = randomUUID();
    return (await deleteAll(tx, left, person, shop)) ? { left } : null;
  });

/**
 * Deletes this person and this shop, whose rows are locked, and writes down
 * under `id` what is left to do. False when nothing is.
 */
async function deleteAll(
  tx: AuthTx,
  id: string,
  person: { id: string; email: string },
  shop: string | null,
  hooks: string[] = [],
): Promise<boolean> {
  const runIds: string[] = [];
  let toCancel: { id: string; live: boolean } | undefined;
  let leavesTest = false;
  if (shop) {
    // ponytail: this takes a second connection while it holds the shop's row.
    // Five tickets for that shop at this moment can hold all of that pool and
    // wait for the row. Then this gives up after ten seconds, nothing is
    // deleted, and asking again works. If it happens, take that connection
    // before the lock.
    const runs = await withWorkspace(shop, runsIn);
    hooks.push(...runs.hooks);
    runIds.push(...runs.runIds);
    // Read under the lock on the shop, which a new one needs to be stored: none
    // is missed. A guest has none. One of the test and a live one can both go on:
    // then the live one is written down, whatever the keys are now, as somebody
    // pays for it. One of the test alone is, where these keys can cancel it.
    const plans = await tx
      .select({ id: subscription.id, live: subscription.live })
      .from(subscription)
      .where(
        and(
          eq(subscription.organizationId, shop),
          notInArray(subscription.status, ENDED),
        ),
      );
    const ofTest = plans.find((p) => !p.live);
    toCancel =
      plans.find((p) => p.live) ??
      (paymentsAre() === "test" ? ofTest : undefined);
    leavesTest = ofTest !== undefined && toCancel !== ofTest;
    // The sessions of the others stay, and no foreign key clears this.
    await tx
      .update(session)
      .set({ activeOrganizationId: null })
      .where(eq(session.activeOrganizationId, shop));
    // The others keep their accounts, and may open another workspace. An AI app
    // was let into this one, so it is not to read that one without being asked.
    await tx
      .delete(oauthConsent)
      .where(
        inArray(
          oauthConsent.userId,
          tx
            .select({ id: member.userId })
            .from(member)
            .where(eq(member.organizationId, shop)),
        ),
      );
    await tx.delete(organization).where(eq(organization.id, shop));
  }
  await deleteAccount(tx, person);
  if (leavesTest) testLeft();
  if (!hooks.length && !runIds.length && !toCancel) return false;
  await tx.insert(closing).values({
    id,
    hooks,
    runIds,
    subscriptionId: toCancel?.id,
    subscriptionLive: toCancel?.live,
  });
  return true;
}

/** Deletes this person, whose row is locked, and every way in that they had. */
async function deleteAccount(
  tx: AuthTx,
  person: { id: string; email: string },
): Promise<void> {
  // No foreign key leads to these. A sign-in link holds the address as it was
  // typed, and a passkey that was begun holds the id, as does the code of an AI
  // app that was just agreed to. Compared with the quotes around it, so that
  // a@x.com does not take aa@x.com with it.
  const holds = (key: string, value: string) =>
    sql`position(${`"${key}":${JSON.stringify(value.toLowerCase())}`} in lower(${verification.value})) > 0`;
  await tx
    .delete(verification)
    .where(
      sql`${holds("email", person.email)} or ${holds("id", person.id)} or ${holds("userid", person.id)}`,
    );
  await tx
    .delete(invitation)
    .where(eq(sql`lower(${invitation.email})`, person.email.toLowerCase()));
  await tx.delete(invite).where(eq(invite.email, person.email.toLowerCase()));
  await tx.delete(user).where(eq(user.id, person.id));
}

/**
 * Every hook a run of this shop can be waiting on, and every run that was
 * written down. Answered asks too: the wake after an answer can be lost, and
 * once the shop is gone nobody can answer again. The rest find no run, which is
 * quiet. Only a closed case is surely past them all. A case whose run was not
 * written down leaves the token it was started with, which names that run.
 */
async function runsIn(tx: Tx) {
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
  const opened = await tx
    .select({ id: cases.id, runId: cases.runId })
    .from(cases);
  return {
    hooks: [
      ...asked.map(({ id }) => `ask:${id}`),
      ...proposed.map(({ id }) => `resume:${id}`),
      ...opened.flatMap(({ id, runId }) => (runId ? [] : [`case:${id}`])),
    ],
    runIds: opened.flatMap(({ runId }) => runId ?? []),
  };
}

const leftOf = async (id: string) => {
  const [found] = await authDb
    .select({
      hooks: closing.hooks,
      runIds: closing.runIds,
      subscriptionId: closing.subscriptionId,
      subscriptionLive: closing.subscriptionLive,
    })
    .from(closing)
    .where(eq(closing.id, id))
    .catch(dropData);
  return found;
};
/** Forgets what was read, and nothing that was written down since. */
const forget = (id: string, read: { hooks: string[]; runIds: string[] }) =>
  authDb
    .delete(closing)
    .where(
      and(
        eq(closing.id, id),
        eq(closing.hooks, read.hooks),
        eq(closing.runIds, read.runIds),
      ),
    )
    .catch(dropData);

/** `deleteRuns` takes no more at once, and the host is not asked for more either. */
const AT_ONCE = 100;
const inLots = <T>(all: T[]) =>
  Array.from({ length: Math.ceil(all.length / AT_ONCE) }, (_, i) =>
    all.slice(i * AT_ONCE, (i + 1) * AT_ONCE),
  );
/** The token a run was started with. Nothing in the run waits on it. */
const isStart = (token: string) => token.startsWith("case:");

/** The host may have said how long to wait. The step does so only for that error. */
const toThrow = (failed: unknown[]) =>
  failed
    .filter((e) => RetryableError.is(e))
    .sort((a, b) => +b.retryAfter - +a.retryAfter)[0] ?? failed[0];

/**
 * Each run finds its shop gone and ends. A wake that fails must not keep the
 * others from theirs, so it is thrown only after all were tried.
 */
async function wakeAll(hooks: string[]): Promise<void> {
  const failed: unknown[] = [];
  for (const lot of inLots(hooks.filter((token) => !isStart(token))))
    await Promise.all(
      lot.map((token) => wake(token).catch((e) => failed.push(e))),
    );
  if (failed.length) throw toThrow(failed);
}

/** The runs that only the token of their start names. Adds to `failed`. */
async function unwritten(
  hooks: string[],
  failed: unknown[],
): Promise<string[]> {
  const runIds: string[] = [];
  for (const lot of inLots(hooks.filter(isStart)))
    await Promise.all(
      lot.map(async (token) => {
        try {
          runIds.push((await getHookByToken(token)).runId);
        } catch (e) {
          // Its run never started, or it is from before runs had such a token.
          if (!HookNotFoundError.is(e)) failed.push(e);
        }
      }),
    );
  return runIds;
}

/**
 * Deletes what the host stored of these runs. One that still goes is cancelled
 * first. Adds to `failed`.
 */
async function erase(runIds: string[], failed: unknown[]): Promise<void> {
  let left = 0;
  for (const lot of inLots([...new Set(runIds)])) {
    try {
      const still = await kept(lot);
      if (!still.length) continue;
      // One that ended meanwhile cannot be cancelled: the second look tells.
      await Promise.all(
        still.map((id) =>
          getRun(id)
            .cancel()
            .catch(() => {}),
        ),
      );
      left += (await kept(still)).length;
    } catch (e) {
      // In a step, `deleteRuns` throws for one run that can be tried again, and
      // does not say which of its lot still go. The sweep, which is no step, is
      // told, and cancels those.
      failed.push(e);
    }
  }
  if (left) failed.push(new Error(`${left} run(s) could not be deleted`));
}

/** Tries to delete these, and gives those that still have their data. */
async function kept(runIds: string[]): Promise<string[]> {
  const { results } = await deleteRuns(runIds);
  return results
    .filter(({ outcome }) => outcome === "skipped" || outcome === "failed")
    .map(({ runId }) => runId);
}
