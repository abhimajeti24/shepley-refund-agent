import { and, eq, ne, sql } from "drizzle-orm";
import { getRun, start } from "workflow/api";
import {
  HookConflictError,
  RunExpiredError,
  WorkflowRunNotFoundError,
} from "workflow/errors";
import { openCase } from "@/agent/cases";
import { type Choice, decide, STOPPED, undoDecision } from "@/asks/asks";
import { stillWaits } from "@/asks/queries";
import { AuthError, hasLeft, type Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { type Tx, withWorkspace } from "@/db/client";
import { asks, cases, decisions, proposals } from "@/db/schema";
import { atVolume } from "@/gate/gate";
import { atLimit, currentLimits } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { logError } from "@/lib/log";
import { allows, inForce, matches } from "@/memory/answers";
import { everUsed } from "@/memory/queries";
import { type QuestionFacts, raises } from "@/memory/questions";
import { doneByHand } from "@/shop/by-hand";
import { builtIn } from "@/shop/policy";
import { placeOrder } from "@/shop/scenario";
import { isShown, type Seen, seenNow, sentOf, unsettled } from "@/shop/sent";
import { siteStopped } from "@/shop/site-stop";
import { setStopped, stopped } from "@/shop/stop";
import { sampleShopOnly, storeOf } from "@/shop/store";
import { tryCopy } from "@/shopify/copy";
import { caseFlow } from "./case";
import { fromTemplate, type SampleName, samples } from "./samples";
import { wake } from "./wake";

/** How often a refused start looks again for the run that has the case, and after how long. */
const LOOKS = 10;
const LOOK_AGAIN_MS = 500;

/** Whether this run is past its start. One that cannot be read may never have been one. */
const hasBegun = (runId: string, unread: (e: unknown) => void) =>
  getRun(runId).status.then(
    (status) => status !== "pending",
    (e) => {
      // No such run, or one whose records are gone, as a guest's are: nothing
      // is wrong. A service that does not answer should show.
      if (!WorkflowRunNotFoundError.is(e) && !RunExpiredError.is(e)) unread(e);
      return false;
    },
  );

/** Whether the start that won has written its run down, or the case has moved on. */
const needsNoRun = (workspaceId: string, caseId: string) =>
  withWorkspace(workspaceId, async (tx) => {
    const [c] = await tx
      .select({ state: cases.state, runId: cases.runId })
      .from(cases)
      .where(eq(cases.id, caseId));
    return c?.state !== "working" || c.runId !== null;
  });

/**
 * Starts a case's durable run and writes down which it is. A case has one run,
 * however often and however simultaneously this is called: any later call is
 * told of the first one's, and throws when that one neither begins nor is
 * written down within a few seconds. With `forget`, what the run was told and
 * what it found is deleted when it ends.
 */
export async function startCase(
  workspaceId: string,
  caseId: string,
  forget = false,
): Promise<{ runId: string }> {
  let runId: string;
  try {
    ({ runId } = await start(caseFlow, [workspaceId, caseId], {
      experimental_retention: forget ? 0 : "default",
      hook: {
        token: `case:${caseId}`,
        // Without this the token is free as soon as the run ends, and a caller
        // that looked at the case just before would start a second run on it.
        // The library allows 30 days, counted from the start.
        // ponytail: a run that lasts longer, and was never written down, has
        // that moment again when it ends.
        minRetention: "29 days",
      },
    }));
  } catch (e) {
    if (!HookConflictError.is(e) || !e.conflictingRunId) throw e;
    runId = e.conflictingRunId;
    // That run may have lost its first message, or never have become a run.
    // Written down, it would keep every later call from starting the case. So
    // this fails instead, and the next call comes here again: by then the
    // library sends the message once more, or lets another run have the case.
    // Once is enough: every look would say the same.
    let told = false;
    const tell = (failed: unknown) => {
      if (!told) logError(`run ${runId}`, failed);
      told = true;
    };
    for (let looks = 0; !(await hasBegun(runId, tell)); looks++) {
      if (await needsNoRun(workspaceId, caseId)) return { runId };
      if (looks === LOOKS) throw e;
      await new Promise((again) => setTimeout(again, LOOK_AGAIN_MS));
    }
  }
  // Started just now, or begun before: failing here must not look as if the
  // case had no run. The next call for it learns its run from the conflict.
  await withWorkspace(workspaceId, (tx) =>
    tx.update(cases).set({ runId }).where(eq(cases.id, caseId)),
  ).catch((e) => logError(`run of ${caseId}`, e));
  return { runId };
}

/**
 * Makes whatever opens a case in this shop wait its turn until the transaction
 * ends. Two at once would both count the last free place, both miss the other's
 * idempotency key, or pick one order number.
 */
export const oneAtATime = (tx: Tx, workspaceId: string) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('samples:' || ${workspaceId}))`,
  );

/** Whether a guest's shop has had all its cases, samples and tickets alike. */
export const isFull = async (
  tx: Tx,
  { guest }: { guest?: boolean },
): Promise<boolean> => !!guest && (await tx.$count(cases)) >= guestLimits.cases;

/** A sample case is there, and no run works on it. Its cause says why. */
export class NotStarted extends Error {}

/**
 * Opens a sample case in this shop and starts its run. Its turns are played
 * back, so it needs no key and spends nothing. "full" when a guest's shop has
 * had all it may. `now` is the day of the order and of the case. Throws in the
 * workspace of a store.
 */
export async function startSampleCase(
  member: Member,
  which: SampleName,
  now = new Date(),
): Promise<{ caseId: string } | "full"> {
  if (!hasRole(member.role, "approver")) throw new AuthError("forbidden");
  const caseId = await withWorkspace(member.workspaceId, async (tx) => {
    await sampleShopOnly(tx);
    await oneAtATime(tx, member.workspaceId);
    if (await isFull(tx, member)) return null;
    const { recording, scene, ticket } = samples[which];
    // One moment for both, so the order and the turns agree on the day.
    const placed = await placeOrder(tx, scene, now.getTime());
    const id = await openCase(tx, ticket(placed), now, true);
    const { afterNo } = recording;
    await tx
      .update(cases)
      .set({
        replay: {
          turns: fromTemplate(recording, placed, now),
          source: recording.recordedOn === null ? "scripted" : "recorded",
          recordedOn: recording.recordedOn,
          sample: which,
          ...(afterNo && {
            afterNo: {
              recordedOn: afterNo.recordedOn,
              reason: afterNo.reason,
            },
          }),
        },
      })
      .where(eq(cases.id, id));
    return id;
  });
  if (!caseId) return "full";
  try {
    await startCase(member.workspaceId, caseId, Boolean(member.guest));
  } catch (e) {
    // No run works on it, so it must not say "working" for ever. The app may
    // not delete a case, so this one stays, and counts.
    await withWorkspace(member.workspaceId, (tx) =>
      tx
        .update(cases)
        .set({ state: "taken_over" })
        .where(and(eq(cases.id, caseId), eq(cases.state, "working"))),
    );
    throw new NotStarted("The run of a sample case did not start", {
      cause: e,
    });
  }
  return { caseId };
}

/**
 * The sample a visitor gets next: asks until one of those has been answered,
 * then again and flagged in turn.
 */
export async function nextSample(
  tx: Tx,
): Promise<"asks" | "again" | "flagged"> {
  const name = sql`${cases.replay}->>'sample'`;
  const [answered] = await tx
    .select({ askId: decisions.askId })
    .from(decisions)
    .innerJoin(
      asks,
      and(
        eq(asks.workspaceId, decisions.workspaceId),
        eq(asks.id, decisions.askId),
      ),
    )
    .innerJoin(
      cases,
      and(eq(cases.workspaceId, asks.workspaceId), eq(cases.id, asks.caseId)),
    )
    .where(sql`${name} = 'asks'`)
    .limit(1);
  if (!answered) return "asks";
  const [started] = await tx
    .select({
      again: sql<number>`count(*) filter (where ${name} = 'again')`.mapWith(
        Number,
      ),
      flagged: sql<number>`count(*) filter (where ${name} = 'flagged')`.mapWith(
        Number,
      ),
    })
    .from(cases);
  return started.again <= started.flagged ? "again" : "flagged";
}

/**
 * The saved answers that should close this sample by itself, by the rules of
 * the gate as they are now. The order is not placed yet, so its facts are the
 * scene's.
 */
async function closedBy(
  tx: Tx,
  which: SampleName,
  now: Date,
): Promise<string[]> {
  const { product, ...days } = samples[which].scene;
  const facts: QuestionFacts = {
    daysSinceOrder: days.orderedDaysAgo,
    daysSinceDelivery: days.orderedDaysAgo - days.deliveredAfter,
    daysLate: days.deliveredAfter - days.dueAfter,
    finalSale: false,
    categories: [product.category],
    orderStatus: "delivered",
    intent: "damaged_or_wrong",
  };
  if (!raises("late_parcel", facts, builtIn.days)) return [];
  const question = {
    kind: "late_parcel",
    what: "",
    facts,
    known: true,
  } as const;
  const about = (await inForce(tx, now, builtIn.policyVersion)).filter((a) =>
    matches(a, question),
  );
  if (!about.length || !about.every((a) => allows(a, "refund"))) return [];
  // What people approved fills the day too, before it has gone out: until then
  // its case is worked on.
  // ponytail: so does an undone approval once its case is worked on again, and
  // then this names an answer too few.
  const [{ approved }] = await tx
    .select({
      approved: sql<number>`coalesce(sum(${proposals.amountCents}), 0)::int`,
    })
    .from(decisions)
    .innerJoin(
      proposals,
      and(
        eq(proposals.workspaceId, decisions.workspaceId),
        eq(proposals.id, decisions.proposalId),
      ),
    )
    .innerJoin(
      cases,
      and(
        eq(cases.workspaceId, proposals.workspaceId),
        eq(cases.id, proposals.caseId),
        eq(cases.state, "working"),
      ),
    );
  const limits = await currentLimits(tx);
  const volume = {
    ...limits.volume,
    workspaceDailyCents: limits.volume.workspaceDailyCents - approved,
  };
  // A sample case is only ever run in a sample shop, which is one of dollars.
  const held =
    atLimit(limits, "refund", product.priceCents, "USD") ??
    (await atVolume(tx, { ...limits, volume }, null, now, "USD"));
  return held || (await stopped(tx)) ? [] : about.map((a) => a.id);
}

/**
 * The sample a visitor gets next, and the saved answers that should close it.
 * Once a case has closed on one, nobody needs to be told: then it names none.
 * Nor does it in the workspace of a store, which gets no sample.
 */
export async function comesNext(tx: Tx, member: Member, now = new Date()) {
  const which = await nextSample(tx);
  const quiet =
    (await everUsed(tx)) ||
    (await isFull(tx, member)) ||
    (await storeOf(tx)) !== null;
  return { which, closedBy: quiet ? [] : await closedBy(tx, which, now) };
}

/**
 * Copies the order from Shopify once more before a person's yes to it counts.
 * Gives why it cannot be checked, or null. A reply they wrote rests on their own
 * word, as does what staff did in Shopify themselves, and an ask that no longer
 * waits is turned away without this.
 */
async function recheck(
  { workspaceId, role }: Member,
  askId: string,
  c: Choice,
): Promise<string | null> {
  const rests =
    c.choice === "approve" ||
    (c.choice === "change" && c.proposal.action !== "reply_only");
  if (!rests || !hasRole(role, "approver")) return null;
  const waiting = await withWorkspace(workspaceId, async (tx) => {
    if (!(await storeOf(tx))) return null;
    const [found] = await tx
      .select({ caseId: asks.caseId, action: proposals.action })
      .from(asks)
      .innerJoin(cases, eq(cases.id, asks.caseId))
      .leftJoin(decisions, eq(decisions.askId, asks.id))
      .leftJoin(proposals, eq(proposals.id, asks.proposalId))
      // Of one that asks what became of something, `decide` takes no yes.
      .where(and(eq(asks.id, askId), stillWaits, ne(asks.rule, "in_doubt")));
    return found && { ...found, stopped: await siteStopped(tx) };
  });
  if (!waiting) return null;
  const action = c.choice === "change" ? c.proposal.action : waiting.action;
  if (action && doneByHand(action)) return null;
  // Said before Shopify is asked, as its answer would change nothing.
  if (waiting.stopped) return STOPPED;
  // Outside of any transaction: Shopify can take its time.
  const copied = await tryCopy(workspaceId, waiting.caseId);
  if (copied === "down")
    // Some reasons do not pass, such as another currency, so there is a way out.
    return "The orders could not be copied from Shopify, so nothing was decided. Try again in a minute, or take this case over.";
  if (copied === "gone")
    return "Shopify no longer lets Shepley in, so the order can't be checked. Take this case over.";
  return null;
}

/** How long a person's answer waits for a copy that it does not need. */
const PATIENCE = 8_000;
/**
 * What Shopify shows of something that was sent, right before a person says
 * whether it went out. If it shows it, the order is copied too.
 */
async function lookFirst(
  { workspaceId, role }: Member,
  askId: string,
  { choice }: Choice,
): Promise<Seen | undefined> {
  const says = choice === "went_out" || choice === "take_over";
  if (!says || !hasRole(role, "approver")) return;
  const sent = await withWorkspace(workspaceId, async (tx) => {
    const [found] = await tx
      .select({ caseId: asks.caseId })
      .from(asks)
      .innerJoin(cases, eq(cases.id, asks.caseId))
      .leftJoin(decisions, eq(decisions.askId, asks.id))
      .where(and(eq(asks.id, askId), stillWaits, eq(asks.rule, "in_doubt")));
    return found ? sentOf(tx, found.caseId) : null;
  });
  if (!unsettled(sent)) return;
  const seen = await seenNow(workspaceId, sent);
  if (isShown(seen))
    await tryCopy(workspaceId, sent.p.caseId, undefined, PATIENCE);
  return seen;
}

/**
 * Does this for a member, and takes it back if they are gone from the workspace
 * by the end of it: the press may have waited for Shopify or for another one.
 * What was stored holds the shop's row, which taking somebody out needs too. So
 * either that came first and is seen here, or it comes after this is done. The
 * same answer or undo given again stores nothing and holds nothing: somebody who
 * goes in that moment still reads what it says, and nothing changes.
 */
async function asMember<T>(
  member: Member,
  fn: (tx: Tx) => Promise<T>,
): Promise<T | "forbidden"> {
  let gone = false;
  return withWorkspace(member.workspaceId, async (tx) => {
    const result = await fn(tx);
    gone = await hasLeft(member);
    if (gone) tx.rollback();
    return result;
  }).catch((e) => {
    if (gone) return "forbidden" as const;
    throw e;
  });
}

/**
 * Stores a person's answer, then wakes the run waiting on it. The run reads
 * the answer from the database, so the wake carries nothing. Answering again
 * wakes it again, which is how a lost wake is recovered. In a real shop a yes
 * is held against a fresh copy of the order.
 */
export async function answerAsk(member: Member, askId: string, c: Choice) {
  const problem = await recheck(member, askId, c);
  if (problem) return { ok: false as const, why: "refused" as const, problem };
  const seen = await lookFirst(member, askId, c);
  const result = await asMember(member, (tx) =>
    decide(tx, member, askId, c, seen),
  );
  if (
    typeof result === "object" &&
    (result.ok || result.why === "answered" || result.why === "facts_changed")
  )
    await wake(`ask:${askId}`);
  return result;
}

/**
 * Stops what a person approved on this ask, if it has not started to go out.
 * The record decides; the wake only lets the run hear it before its five
 * seconds are up.
 */
export async function undo(member: Member, askId: string) {
  const result = await asMember(member, (tx) =>
    undoDecision(tx, member, askId),
  );
  if (result === "undone") await wake(`undo:${askId}`);
  return result;
}

/**
 * Stops or resumes all runs. On resume, every run held at its action is woken.
 * Admins only.
 */
export async function stopAll(member: Member, stop: boolean) {
  const held = await withWorkspace(member.workspaceId, async (tx) => {
    await setStopped(tx, member, stop);
    if (stop) return [];
    // ponytail: wakes every proposal of a working case; only runs held at
    // their action hold a resume hook, the rest find none.
    return tx
      .select({ id: proposals.id })
      .from(proposals)
      .innerJoin(cases, eq(cases.id, proposals.caseId))
      .where(eq(cases.state, "working"));
  });
  for (const { id } of held) await wake(`resume:${id}`);
}
