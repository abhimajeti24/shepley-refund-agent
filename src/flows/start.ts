import { resumeHook, start } from "workflow/api";
import { HookNotFoundError } from "workflow/errors";
import { type Choice, decide } from "@/asks/asks";
import type { Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { caseFlow } from "./case";

/** Starts a case's durable run. */
export async function startCase(
  workspaceId: string,
  caseId: string,
): Promise<{ runId: string }> {
  const run = await start(caseFlow, [workspaceId, caseId]);
  return { runId: run.runId };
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
