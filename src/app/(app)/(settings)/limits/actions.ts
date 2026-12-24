"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { AuthError, type Member, requireMember } from "@/auth/guard";
import { turnAway } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { LimitsForm, previewLimits, saveLimits } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { logError } from "@/lib/log";

/**
 * Why nobody here may save now. "stale": the sign-in is a day old. "elsewhere":
 * it is for another workspace than the form.
 */
export type Barred = "stale" | "elsewhere";
/** "changed": someone else saved since. */
export type Saved = "ok" | "changed" | Barred | { problem: string };
export type Preview = Awaited<ReturnType<typeof previewLimits>>;

const refused = {
  forbidden: "Only an admin can change limits.",
  same: "Nothing was changed, so nothing was saved.",
  full: `A guest shop keeps ${guestLimits.versions} versions of its limits, and this one has them.`,
  unread: "That could not be read. Reload the page and try again.",
  failed: "Something went wrong. Try again.",
};
const no = (why: keyof typeof refused): Saved => ({ problem: refused[why] });

/**
 * The admin asking, or why it is none. The form says which workspace it was made
 * for, which is only compared: the sign-in alone decides where anything is saved.
 */
async function admin(
  workspace: unknown,
): Promise<Member | "forbidden" | Barred> {
  try {
    const member = await requireMember(await headers(), "admin", {
      fresh: true,
    });
    return member.workspaceId === workspace ? member : "elsewhere";
  } catch (e) {
    turnAway(e);
    return e instanceof AuthError && e.code === "stale" ? "stale" : "forbidden";
  }
}

/** Saves the limits as a new version, if the one they were made from is still the newest. */
export async function saveLimitsAction(
  workspace: unknown,
  next: unknown,
  basedOn: unknown,
): Promise<Saved> {
  const member = await admin(workspace);
  if (member === "forbidden") return no(member);
  if (typeof member === "string") return member;
  const limits = LimitsForm.safeParse(next);
  const version = z.int().min(0).safeParse(basedOn);
  if (!limits.success || !version.success) return no("unread");
  try {
    const result = await withWorkspace(member.workspaceId, (tx) =>
      saveLimits(tx, member, limits.data, version.data),
    );
    // Both times the page shows other limits than the ones in force.
    if (result === "ok" || result === "changed") {
      refresh();
      return result;
    }
    return no(result);
  } catch (e) {
    logError("save limits", e);
    return no("failed");
  }
}

/**
 * What these limits would have meant for recent drafts. Null when that cannot be
 * said. It is the first to hear of a change, so it tells why none can be saved.
 */
export async function previewLimitsAction(
  workspace: unknown,
  next: unknown,
): Promise<Preview | Barred | null> {
  const member = await admin(workspace);
  if (member === "forbidden") return null;
  if (typeof member === "string") return member;
  const limits = LimitsForm.safeParse(next);
  if (!limits.success) return null;
  try {
    return await withWorkspace(member.workspaceId, (tx) =>
      previewLimits(tx, limits.data, new Date()),
    );
  } catch (e) {
    logError("preview limits", e);
    return null;
  }
}
