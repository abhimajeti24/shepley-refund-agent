import { and, eq, sql } from "drizzle-orm";
import { resumeHook, start } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import { openCase } from "@/agent/cases";
import { type Choice, decide, undoDecision } from "@/asks/asks";
import { AuthError, type Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { type Tx, withWorkspace } from "@/db/client";
import { asks, cases, decisions, proposals } from "@/db/schema";
import { placeOrder } from "@/shop/scenario";
import { setStopped } from "@/shop/stop";
import { caseFlow } from "./case";
import { fromTemplate, type SampleName, samples } from "./samples";

/** Starts a case's durable run. */
export async function startCase(
  workspaceId: string,
  caseId: string,
): Promise<{ runId: string }> {
  const run = await start(caseFlow, [workspaceId, caseId]);
  return { runId: run.runId };
}

/**
 * Opens a sample case in this shop and starts its run. Its turns are played
 * back, so it needs no key and spends nothing.
 */
export async function startSampleCase(
  member: Member,
  which: SampleName,
): Promise<{ caseId: string }> {
  if (!hasRole(member.role, "approver")) throw new AuthError("forbidden");
  const caseId = await withWorkspace(member.workspaceId, async (tx) => {
    const { recording, scene, ticket } = samples[which];
    // One moment for both, so the order and the turns agree on the day.
    const now = new Date();
    const placed = await placeOrder(tx, scene, now.getTime());
    const id = await openCase(tx, ticket(placed));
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
  await startCase(member.workspaceId, caseId);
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
 * Stores a person's answer, then wakes the run waiting on it. The run reads
 * the answer from the database, so the wake carries nothing. Answering again
 * wakes it again, which is how a lost wake is recovered.
 */
export async function answerAsk(member: Member, askId: string, c: Choice) {
  const result = await withWorkspace(member.workspaceId, (tx) =>
    decide(tx, member, askId, c),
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
  const result = await withWorkspace(member.workspaceId, (tx) =>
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

/** A run that already moved on has nothing to wake. */
async function wake(token: string) {
  try {
    await resumeHook(token, {});
  } catch (e) {
    if (!HookNotFoundError.is(e)) throw e;
  }
}
