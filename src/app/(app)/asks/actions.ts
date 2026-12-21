"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { Choice, type DecideResult, decide } from "@/asks/asks";
import { AuthError, requireMember } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { logError } from "@/lib/log";

/**
 * A person answers an ask. The session decides the workspace and the role;
 * what the browser sends is read as untrusted. The case's run is woken in
 * Task 5.
 */
export async function decideAction(
  askId: string,
  c: Choice,
): Promise<DecideResult | "not_found" | "forbidden"> {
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
    const result = await withWorkspace(member.workspaceId, (tx) =>
      decide(tx, member, id.data, choice.data),
    );
    refresh();
    return result;
  } catch (e) {
    logError("decide", e);
    return {
      ok: false,
      why: "refused",
      problem: "That did not save. Try again.",
    };
  }
}
