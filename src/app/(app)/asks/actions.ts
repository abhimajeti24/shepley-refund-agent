"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { Choice, type DecideResult } from "@/asks/asks";
import { AuthError, requireMember } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { answerAsk, nextSample, startSampleCase, undo } from "@/flows/start";
import { guestLimits } from "@/guest/limits";
import { logError } from "@/lib/log";
import { offerFor } from "@/memory/save";
import { nameOf } from "./screen";

/**
 * A person answers an ask. The session decides the workspace and the role;
 * what the browser sends is read as untrusted. Then the case's run wakes. An
 * approval also says whether its answer can be saved for the next case.
 */
export async function decideAction(
  askId: string,
  c: Choice,
): Promise<(DecideResult & { offer?: boolean }) | "not_found" | "forbidden"> {
  let member: Awaited<ReturnType<typeof requireMember>>;
  try {
    member = await requireMember(await headers(), "approver");
  } catch (e) {
    if (e instanceof AuthError) return "forbidden";
    throw e;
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
      return { ...result, offer: await canSave(member.workspaceId, id.data) };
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

/** Looked up once the decision has committed, which stands whatever this finds. */
async function canSave(workspaceId: string, askId: string): Promise<boolean> {
  try {
    const offer = await withWorkspace(workspaceId, (tx) => offerFor(tx, askId));
    return offer !== null;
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
    if (e instanceof AuthError) return "forbidden";
    throw e;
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

/** Starts the next sample case, and says which case that is. */
export async function runSampleAction(): Promise<
  { caseId: string } | { problem: string }
> {
  let member: Awaited<ReturnType<typeof requireMember>>;
  try {
    member = await requireMember(await headers(), "approver");
  } catch (e) {
    if (e instanceof AuthError)
      return { problem: "Only approvers can run a sample case." };
    throw e;
  }
  try {
    const which = await withWorkspace(member.workspaceId, nextSample);
    const made = await startSampleCase(member, which);
    if (made === "full")
      return {
        problem: `This guest shop has run its ${guestLimits.samples} sample cases. The ones on the front page still work.`,
      };
    refresh();
    return made;
  } catch (e) {
    logError("sample", e);
    return { problem: "The sample case didn't start. Try again." };
  }
}
