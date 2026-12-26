"use server";

import type { Member } from "@/auth/guard";
import { cancelPlan, subscribe } from "@/billing/subscription";
import { logError } from "@/lib/log";
import { admin } from "../save-setting";

/** "lost": nobody can tell whether it went through. */
async function change<T>(
  what: string,
  workspace: unknown,
  how: (member: Member) => Promise<T>,
) {
  const member = await admin(workspace);
  if (typeof member === "string") return member;
  try {
    return await how(member);
  } catch (e) {
    logError(what, e);
    return "lost";
  }
}

/** The link to pay at is in no reply: the page brings it, to whoever may pay. */
export async function startAction(workspace: unknown) {
  return change("starting Team", workspace, async (member) => {
    const result = await subscribe(member);
    return typeof result === "object" ? "ok" : result;
  });
}

/** Ends Team with the paid month, or at once where none is paid. */
export async function endAction(workspace: unknown) {
  return change("ending Team", workspace, cancelPlan);
}
