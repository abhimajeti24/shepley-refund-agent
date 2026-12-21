import { eq } from "drizzle-orm";
import { resumeHook, start } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import { openCase } from "@/agent/cases";
import { type Choice, decide } from "@/asks/asks";
import { AuthError, type Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { placeOrder } from "@/shop/scenario";
import { caseFlow } from "./case";
import { type SampleName, samples, sampleTurns } from "./samples";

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
    const placed = await placeOrder(tx, samples[which].scene);
    const id = await openCase(tx, samples[which].ticket(placed));
    await tx
      .update(cases)
      .set({
        replay: { turns: sampleTurns(which, placed), source: "scripted" },
      })
      .where(eq(cases.id, id));
    return id;
  });
  await startCase(member.workspaceId, caseId);
  return { caseId };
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

/** A run that already moved on has nothing to wake. */
async function wake(token: string) {
  try {
    await resumeHook(token, {});
  } catch (e) {
    if (!HookNotFoundError.is(e)) throw e;
  }
}
