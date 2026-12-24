"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { type Member, requireMember } from "@/auth/guard";
import { turnAway } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { LimitsForm, previewLimits, saveLimits } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { logError } from "@/lib/log";

export type Saved = { ok: true } | { ok: false; problem: string };
export type Preview = Awaited<ReturnType<typeof previewLimits>>;

const refused = {
  forbidden: "Only an admin can change limits.",
  changed: "The limits changed since you opened this page.",
  same: "Nothing was changed, so nothing was saved.",
  full: `A guest shop keeps ${guestLimits.versions} versions of its limits, and this one has them.`,
  unread: "That could not be read. Reload the page and try again.",
  failed: "Something went wrong. Try again.",
};
const no = (why: keyof typeof refused): Saved => ({
  ok: false,
  problem: refused[why],
});

/** The admin asking, or null for anyone else. */
async function admin(how?: { fresh: true }): Promise<Member | null> {
  try {
    return await requireMember(await headers(), "admin", how);
  } catch (e) {
    turnAway(e, "/limits");
    return null;
  }
}

/** Saves the limits as a new version, if the one they were made from is still the newest. */
export async function saveLimitsAction(
  next: unknown,
  basedOn: unknown,
): Promise<Saved> {
  const member = await admin({ fresh: true });
  if (!member) return no("forbidden");
  const limits = LimitsForm.safeParse(next);
  const version = z.int().min(0).safeParse(basedOn);
  if (!limits.success || !version.success) return no("unread");
  try {
    const result = await withWorkspace(member.workspaceId, (tx) =>
      saveLimits(tx, member, limits.data, version.data),
    );
    // Both times the page shows other limits than the ones in force.
    if (result === "ok" || result === "changed") refresh();
    return result === "ok" ? { ok: true } : no(result);
  } catch (e) {
    logError("save limits", e);
    return no("failed");
  }
}

/** What these limits would have meant for recent drafts. Null when that cannot be said. */
export async function previewLimitsAction(
  next: unknown,
): Promise<Preview | null> {
  // Not `fresh`: nobody is sent away in the middle of typing.
  const member = await admin();
  const limits = LimitsForm.safeParse(next);
  if (!member || !limits.success) return null;
  try {
    return await withWorkspace(member.workspaceId, (tx) =>
      previewLimits(tx, limits.data, new Date()),
    );
  } catch (e) {
    logError("preview limits", e);
    return null;
  }
}
