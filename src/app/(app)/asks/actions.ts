"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { Choice, type DecideResult } from "@/asks/asks";
import { requireMember } from "@/auth/guard";
import { nameOf } from "@/auth/names";
import { turnAway } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { answerAsk, comesNext, startSampleCase, undo } from "@/flows/start";
import { guestLimits } from "@/guest/limits";
import { logError } from "@/lib/log";
import { everUsed } from "@/memory/queries";
import { afterApproval } from "@/memory/save";

/**
 * A person answers an ask. The session decides the workspace and the role;
 * what the browser sends is read as untrusted. Then the case's run wakes. An
 * approval also says whether to stay on its ask.
 */
export async function decideAction(
  askId: string,
  c: Choice,
): Promise<(DecideResult & { stay?: boolean }) | "not_found" | "forbidden"> {
  let member: Awaited<ReturnType<typeof requireMember>>;
  try {
    member = await requireMember(await headers(), "approver");
  } catch (e) {
    turnAway(e);
    return "forbidden";
  }
  const id = z.string().min(1).safeParse(askId);
  const choice = Choice.safeParse(c);
  if (!id.success || !choice.success)
    return {
      ok: false,
      why: "refused",
      problem: "That answer could not be read.",
    };
  try {
    const result = await answerAsk(member, id.data, choice.data);
    refresh();
    // Who answered first, by name rather than by id.
    if (typeof result === "object" && !result.ok && result.why === "answered")
      return { ...result, by: await nameOf(result.by, member) };
    if (typeof result === "object" && result.ok)
      return { ...result, stay: await stays(member.workspaceId, id.data) };
    return result;
  } catch (e) {
    logError("decide", e);
    return {
      ok: false,
      why: "refused",
      problem: "Something went wrong. Try again.",
    };
  }
}

/**
 * Whether there is something to do on the ask just approved: an answer to save,
 * or, until one has closed a case, to read why there is none. Looked up once the
 * decision has committed, which stands whatever this finds.
 */
async function stays(workspaceId: string, askId: string): Promise<boolean> {
  try {
    return await withWorkspace(workspaceId, async (tx) => {
      const after = await afterApproval(tx, askId);
      return !!after && ("offer" in after || !(await everUsed(tx)));
    });
  } catch (e) {
    logError("offer", e);
    return false;
  }
}

/** Undo inside the five seconds after an approval. Only for this workspace's own asks. */
export async function undoAction(
  askId: string,
): Promise<Awaited<ReturnType<typeof undo>> | "forbidden"> {
  let member: Awaited<ReturnType<typeof requireMember>>;
  try {
    member = await requireMember(await headers(), "approver");
  } catch (e) {
    turnAway(e);
    return "forbidden";
  }
  const id = z
    .string()
    .regex(/^[\w-]{1,80}$/)
    .safeParse(askId);
  if (!id.success) return "not_found";
  const result = await undo(member, id.data);
  refresh();
  return result;
}

/**
 * Starts the next sample case, and says which case that is, and whether a saved
 * answer should close it.
 */
export async function runSampleAction(): Promise<
  { caseId: string; closes: boolean } | { problem: string }
> {
  let member: Awaited<ReturnType<typeof requireMember>>;
  try {
    member = await requireMember(await headers(), "approver");
  } catch (e) {
    turnAway(e);
    return { problem: "Only approvers can run a sample case." };
  }
  try {
    const { which, closedBy } = await withWorkspace(member.workspaceId, (tx) =>
      comesNext(tx, member),
    );
    const made = await startSampleCase(member, which);
    if (made === "full")
      return {
        problem: `A guest shop opens ${guestLimits.samples} cases, sample cases and tickets together, and this one has them. The cases on the front page still work.`,
      };
    refresh();
    return { ...made, closes: closedBy.length > 0 };
  } catch (e) {
    logError("sample", e);
    return { problem: "The sample case didn't start. Try again in a minute." };
  }
}
