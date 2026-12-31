import { and, desc, eq, notInArray, sql } from "drizzle-orm";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { subscription } from "@/db/auth-schema";
import { authDb, authTransaction, withWorkspace } from "@/db/client";
import { paymentsAre } from "@/lib/env";
import { dropData, logError } from "@/lib/log";
import { REVIEW } from "@/review/id";
import { type Store, storeOf } from "@/shop/store";
import { type PlanName, plans } from "./plans";
import { BillingDown, billing, ENDED, Refused, type Remote } from "./razorpay";

// The sign-in tables have no row-level security: every query here names the
// workspace or one subscription. Every one that reads names the mode too: a
// subscription that was made with the other kind of keys, test or live, is as if
// it were not there. Nobody pays for one of the test, and these keys can neither
// ask about it nor cancel it.
//
// Razorpay may take 8 seconds for an answer. No row is locked in that time, and
// no transaction holds a change, so whoever opens a case, reads the plan or
// deletes the workspace never waits for it.

/** What our own row says of a workspace's plan. */
export type Standing = {
  plan: PlanName;
  /**
   * The plan that holds: this one, or Sandbox once Razorpay has not answered for
   * too long. What `planNow` gives, but nobody is asked for it.
   */
  holds: PlanName;
  /** Razorpay's word, or null when there never was a subscription. */
  status: string | null;
  /** The end of the paid month, while the plan is Team. */
  until: Date | null;
  /** Razorpay was asked to end Team with the paid month. */
  ending: boolean;
  /**
   * Razorpay said yes to that. While it is false and `ending` is true the answer
   * was lost, or Razorpay was never reached: `cancelPlan` again finds out.
   */
  endingKnown: boolean;
  /** Razorpay's page to pay on, for one that has not ended. */
  url: string | null;
  checkedAt: Date | null;
};

const HOUR = 3_600_000;
/** How long Team holds past the paid month when Razorpay cannot be asked. */
const GRACE = 3 * 24 * HOUR;

/** Of one that was made with the kind of keys there is now. */
const ofThisMode = () => eq(subscription.live, paymentsAre() === "live");
/** Of one that has not ended, as far as we know. */
const goesOn = notInArray(subscription.status, ENDED);
const planOf = (status: string | undefined): PlanName =>
  status === "active" || status === "pending" ? "team" : "sandbox";

type Row = typeof subscription.$inferSelect;
const old = (row: Row, now: Date) => +now - +row.checkedAt > HOUR;
/** Without a date it counts from when Razorpay last said how it stands. */
const endOf = (row: Row) => row.currentEnd ?? row.checkedAt;
/** The plan by what stands in the row, with the three days of grace. */
const held = (row: Row | undefined, now: Date): PlanName =>
  row && +now - +endOf(row) > GRACE && old(row, now)
    ? "sandbox"
    : planOf(row?.status);

/** The newest. One that goes on always is: no other can start before it ends. */
async function latest(workspaceId: string) {
  const [row] = await authDb
    .select()
    .from(subscription)
    .where(and(eq(subscription.organizationId, workspaceId), ofThisMode()))
    .orderBy(desc(subscription.createdAt))
    .limit(1)
    .catch(dropData);
  return row;
}

/** The one that goes on, if there is one. */
async function current(workspaceId: string) {
  const row = await latest(workspaceId);
  return row && !ENDED.includes(row.status) ? row : undefined;
}

export async function standing(
  workspaceId: string,
  now = new Date(),
): Promise<Standing> {
  const row = await latest(workspaceId);
  const plan = planOf(row?.status);
  const team = plan === "team";
  return {
    plan,
    holds: held(row, now),
    status: row?.status ?? null,
    until: team ? row.currentEnd : null,
    ending: team && row.cancelAskedAt !== null,
    endingKnown: team && row.cancelKnownAt !== null,
    url: row && !ENDED.includes(row.status) ? row.url : null,
    checkedAt: row?.checkedAt ?? null,
  };
}

/** Who can end Team so that whoever pays for it is not charged any more. */
export type EndedBy =
  /** An admin, on the Plan page. */
  | "admin"
  /** Whoever runs the site, at Razorpay: the Plan page has no button for it. */
  | "us";

/**
 * Whoever goes may be the one who pays for Team, and nobody here knows who that
 * is. This says who can end it first, or null when nobody can be charged for it:
 * payments are a test, there is no Team, nobody has paid yet, or Razorpay said
 * that it ends. Without asking there: what it last said is enough to warn.
 */
export function stillCharged(s: Standing): EndedBy | null {
  if (paymentsAre() === "test" || !s.url) return null;
  if (s.status === "created" || s.endingKnown) return null;
  // Of these two it only offers a new start. After too long a silence, nothing.
  const givenUp = s.status === "halted" || s.status === "paused";
  return givenUp || s.plan !== s.holds ? "us" : "admin";
}

/**
 * Stores what Razorpay said when it was asked at `asked`. Two may ask at once,
 * and the one that asked later wins, whichever is answered first: so whatever
 * happened before somebody asked is never overwritten by an older answer. An
 * end always counts, and nothing comes after it.
 */
const keep = (said: Remote, asked: string) =>
  authDb
    .update(subscription)
    .set({
      status: said.status,
      currentEnd: said.currentEnd,
      checkedAt: sql`${asked}::timestamptz`,
    })
    .where(
      and(
        eq(subscription.id, said.id),
        goesOn,
        ENDED.includes(said.status)
          ? undefined
          : sql`${subscription.checkedAt} <= ${asked}::timestamptz`,
      ),
    )
    .catch(dropData);

/**
 * Asks Razorpay and keeps the answer. Null for one we do not have, and for one
 * that was made with the other kind of keys, of which nothing is asked.
 */
async function look(id: string): Promise<(Remote & { asked: string }) | null> {
  // The database's clock, as servers may differ. As text, to the microsecond.
  const [row] = await authDb
    .select({ asked: sql<string>`clock_timestamp()::text` })
    .from(subscription)
    .where(and(eq(subscription.id, id), ofThisMode()))
    .catch(dropData);
  if (!row) return null;
  const said = await billing.read(id);
  await keep(said, row.asked);
  return { ...said, asked: row.asked };
}

/**
 * Asks Razorpay what holds now and keeps it. This is the one call that does not
 * know the workspace. Throws `BillingDown`, with the row as it was, when there
 * is no answer, and also when Razorpay does not know the subscription: ours came
 * from there, so that is no news about it.
 */
export async function sync(id: string): Promise<void> {
  await look(id).catch((e) => {
    throw e instanceof Refused ? new BillingDown(e.message) : e;
  });
}

/**
 * The same for whoever looks at a workspace's plan, about the one that goes on
 * there, if there is one. False when Razorpay gave no answer.
 * ponytail: each opening of the Plan page asks once, so a member who reloads in
 * a loop can use up the account's rate limit, and then presses and knocks fail
 * too. Before sign-up opens to others: do not ask when `checkedAt` is a few
 * seconds old.
 */
export async function syncHere(workspaceId: string): Promise<boolean> {
  const row = await current(workspaceId);
  try {
    if (row) await sync(row.id);
    return true;
  } catch (e) {
    if (!(e instanceof BillingDown)) throw e;
    logError("asking about a plan", e);
    return false;
  }
}

/** When `planNow` last asked about a subscription, and that call. */
const lookedAt = new Map<string, { at: number; done: Promise<unknown> }>();

/**
 * Tickets that come together share one call, and after one that failed the next
 * minute's tickets do not wait 8 seconds each.
 */
function syncOnce(id: string, now: number): Promise<unknown> {
  const before = lookedAt.get(id);
  if (before && now - before.at < 60_000) return before.done;
  for (const [other, { at }] of lookedAt)
    if (now - at >= 60_000) lookedAt.delete(other);
  const done = sync(id).catch((e) => logError("asking about a plan", e));
  lookedAt.set(id, { at: now, done });
  return done;
}

/**
 * The plan that holds now. Asks Razorpay only when nobody did in the last hour,
 * and the paid month is over or there is none yet: somebody may have paid, and
 * no knock came through. When it cannot be asked, Team holds for three more
 * days: an outage locks nobody out, and nobody keeps Team by one.
 */
export async function planNow(
  workspaceId: string,
  now: Date,
): Promise<PlanName> {
  let row = await latest(workspaceId);
  if (row && endOf(row) < now && old(row, now) && !ENDED.includes(row.status)) {
    await syncOnce(row.id, +now);
    row = await latest(workspaceId);
  }
  return held(row, now);
}

/** What goes on here: one entry for each workspace and what was pressed. */
const running = new Map<string, Promise<unknown>>();
/**
 * Each holds one of the pool's five connections until Razorpay has answered.
 * The other two are for its own short queries, and for everybody else's.
 */
const AT_ONCE = 3;
/**
 * How long a press waits for one on another server, which has at most four
 * calls of 8 seconds to make. One that vanished may keep the lock for longer.
 * Exported for the tests.
 */
export const lockWait = { ms: 35_000 };

/**
 * Runs `fn` while nobody else changes this workspace's subscription, on any
 * server. The same press again shares the answer of the first. "down" when
 * Razorpay gave none, or a no, and when the wait for the lock was too long.
 */
function alone<T>(
  what: string,
  workspaceId: string,
  fn: () => Promise<T>,
): Promise<T | "down"> {
  const key = `${what}:${workspaceId}`;
  const same = running.get(key) as Promise<T | "down"> | undefined;
  if (same) return same;
  const down = (e: unknown) => {
    logError(what, e);
    return "down" as const;
  };
  // ponytail: the fourth at one moment on one server has to press again. If
  // that happens, give these locks a pool of their own.
  if (running.size >= AT_ONCE)
    return Promise.resolve(down(new Error("too many at once")));
  const mine = authTransaction(async (tx) => {
    await tx.execute(
      sql`select set_config('lock_timeout', ${String(lockWait.ms)}, true)`,
    );
    // Two numbers, where every other lock has one: those never meet. It is all
    // this transaction does: what `fn` stores is there at once.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('billing'), hashtext(${workspaceId}))`,
    );
    return fn();
  })
    .catch((e) =>
      e instanceof BillingDown ||
      e instanceof Refused ||
      e.cause?.code === "55P03" // It waited too long for the lock.
        ? down(e)
        : dropData(e),
    )
    .finally(() => running.delete(key));
  running.set(key, mine);
  return mine;
}

/**
 * Whether this is the shop that all reviewers share, while payments are real. It
 * starts no plan then: they press everything there is, and would really pay.
 */
export const staysOnSandbox = (workspaceId: string) =>
  workspaceId === REVIEW && paymentsAre() === "live";

/**
 * Whether Team is not for this shop: once payments are real it is only for one
 * whose store is connected. What it has it keeps, and can end.
 */
export const noStoreForTeam = (store: Store | null) =>
  paymentsAre() === "live" && store?.state !== "connected";

/** Gives the link to pay at. One that is not paid yet gives its own again. */
export async function subscribe(
  member: Member,
): Promise<
  { url: string } | "forbidden" | "guest" | "no_store" | "already" | "down"
> {
  if (!hasRole(member.role, "admin")) return "forbidden";
  if (member.guest) return "guest";
  const { workspaceId } = member;
  if (staysOnSandbox(workspaceId)) return "forbidden";
  return alone("starting a plan", workspaceId, async () => {
    if (noStoreForTeam(await withWorkspace(workspaceId, storeOf)))
      return "no_store";
    const row = await current(workspaceId);
    if (row?.status === "created") return { url: row.url };
    if (row) {
      const givenUp = (status: string) =>
        status === "halted" || status === "paused";
      if (!givenUp(row.status)) return "already";
      // Ours may be old, and cancelling cannot be undone.
      const now = await look(row.id);
      if (!now) return "down"; // The workspace is gone.
      if (givenUp(now.status))
        await keep(await billing.cancel(row.id, "now"), now.asked);
      else if (!ENDED.includes(now.status)) return "already";
    }
    return begin(workspaceId);
  });
}

/**
 * Nobody has the link of a new subscription before it is stored. So one that is
 * not, because its answer was lost, the database failed or the workspace is
 * gone, is never paid and runs out by itself. It carries no note of whose it is.
 */
async function begin(workspaceId: string): Promise<{ url: string } | "down"> {
  const made = await billing.create();
  if (made.paise !== plans.team.paise) {
    logError(
      "starting a plan",
      new Error("Razorpay's plan is not our price in rupees each month"),
    );
    await billing.cancel(made.id, "now");
    return "down";
  }
  const stored = await authDb
    .insert(subscription)
    .values({
      id: made.id,
      organizationId: workspaceId,
      status: made.status,
      currentEnd: made.currentEnd,
      url: made.url,
      live: paymentsAre() === "live",
    })
    // Another one goes on: our connection with the lock was lost on the way.
    .onConflictDoNothing()
    .returning({ id: subscription.id })
    .catch((e) => {
      // It may be stored all the same: then the next press finds it.
      logError("storing a subscription", e);
      return [];
    });
  return stored.length ? { url: made.url } : "down";
}

/** Ends Team with the paid month, and at once where no month is paid. */
export async function cancelPlan(
  member: Member,
): Promise<"ok" | "forbidden" | "none" | "down"> {
  if (!hasRole(member.role, "admin") || member.guest) return "forbidden";
  const { workspaceId } = member;
  return alone("cancelling a plan", workspaceId, async () => {
    const row = await current(workspaceId);
    if (!row) return "none";
    // Ours may be old, and cancelling now would take a month away that was
    // paid since.
    const now = await look(row.id);
    if (!now) return "none";
    if (ENDED.includes(now.status)) return "ok";
    if (now.status === "active") return endWithMonth(row, now.asked);
    await keep(await billing.cancel(row.id, "now"), now.asked);
    return "ok";
  });
}

/**
 * Written down first, because the answer can be lost, and nothing Razorpay says
 * later shows that it will end. Only a yes from Razorpay is a yes, and it gives
 * the same one again when it is asked twice. After a no nothing stays written
 * down, whatever stood there before: nobody is told of an end that may not come.
 */
async function endWithMonth(
  { id, organizationId, cancelAskedAt }: Row,
  asked: string,
): Promise<"ok"> {
  const mark = (set: {
    cancelAskedAt?: Date | null;
    cancelKnownAt?: Date | null;
  }) =>
    authDb
      .update(subscription)
      .set(set)
      .where(
        and(
          eq(subscription.id, id),
          eq(subscription.organizationId, organizationId),
        ),
      )
      .catch(dropData);
  if (!cancelAskedAt) await mark({ cancelAskedAt: new Date() });
  try {
    const said = await billing.cancel(id, "at_end");
    if (ENDED.includes(said.status)) await keep(said, asked);
  } catch (e) {
    if (e instanceof Refused)
      await mark({ cancelAskedAt: null, cancelKnownAt: null });
    throw e;
  }
  await mark({ cancelKnownAt: new Date() });
  return "ok";
}
