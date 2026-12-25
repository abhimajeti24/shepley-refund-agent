// What the actions of a settings form share: who may save, and what came of it.
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { z } from "zod";
import { AuthError, type Member, requireMember } from "@/auth/guard";
import { turnAway } from "@/auth/page";
import { type Tx, withWorkspace } from "@/db/client";
import { guestLimits } from "@/guest/limits";
import { logError } from "@/lib/log";
import { named, type Setting } from "./setting";

/**
 * Why nobody here may save now. "stale": the sign-in is a day old. "elsewhere":
 * it is for another workspace than the form.
 */
export type Barred = "stale" | "elsewhere";
/** "changed": someone else saved since. */
export type Saved = "ok" | "changed" | Barred | { problem: string };

const refused = (what: Setting) => ({
  forbidden: `Only an admin can change ${named[what]}.`,
  same: "Nothing was changed, so nothing was saved.",
  full: `A guest shop keeps ${guestLimits.versions} versions of its ${what}, and this one has them.`,
  unread: "That could not be read. Reload the page and try again.",
  failed: "Something went wrong. Try again.",
});

/**
 * The admin asking, or why it is none. The form says which workspace it was made
 * for, which is only compared: the sign-in alone decides where anything is saved.
 */
export async function admin(
  workspace: unknown,
  { fresh = true } = {},
): Promise<Member | "forbidden" | Barred> {
  try {
    const member = await requireMember(await headers(), "admin", { fresh });
    return member.workspaceId === workspace ? member : "elsewhere";
  } catch (e) {
    turnAway(e);
    return e instanceof AuthError && e.code === "stale" ? "stale" : "forbidden";
  }
}

/** Saves a new version, if the one it was made from is still the newest. */
export async function saveSetting<V>(
  what: Setting,
  form: z.ZodType<V>,
  save: (
    tx: Tx,
    member: Member,
    next: V,
    basedOn: number,
  ) => Promise<"ok" | "forbidden" | "changed" | "same" | "full">,
  sent: { workspace: unknown; next: unknown; basedOn: unknown },
): Promise<Saved> {
  const no = (why: keyof ReturnType<typeof refused>): Saved => ({
    problem: refused(what)[why],
  });
  const member = await admin(sent.workspace);
  if (member === "forbidden") return no(member);
  if (typeof member === "string") return member;
  const next = form.safeParse(sent.next);
  const version = z.int().min(0).safeParse(sent.basedOn);
  if (!next.success || !version.success) return no("unread");
  try {
    const result = await withWorkspace(member.workspaceId, (tx) =>
      save(tx, member, next.data, version.data),
    );
    // Both times the page shows another version than the one in force.
    if (result === "ok" || result === "changed") {
      refresh();
      return result;
    }
    return no(result);
  } catch (e) {
    logError(`save ${what}`, e);
    return no("failed");
  }
}

/**
 * What these values would mean. Null when that cannot be said. It is the first
 * to hear of a change, so it tells why none can be saved.
 */
export async function previewSetting<V, P>(
  what: Setting,
  form: z.ZodType<V>,
  preview: (tx: Tx, next: V, now: Date) => Promise<P>,
  sent: { workspace: unknown; next: unknown },
): Promise<P | Barred | null> {
  const member = await admin(sent.workspace);
  if (member === "forbidden") return null;
  if (typeof member === "string") return member;
  const next = form.safeParse(sent.next);
  if (!next.success) return null;
  try {
    return await withWorkspace(member.workspaceId, (tx) =>
      preview(tx, next.data, new Date()),
    );
  } catch (e) {
    logError(`preview ${what}`, e);
    return null;
  }
}
