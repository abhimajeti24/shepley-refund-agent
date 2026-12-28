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

/**
 * What a form of this workspace may hold, or why it can save none yet. Read from
 * the database, since the browser cannot be believed about it.
 */
type FormOf<V> = (tx: Tx) => Promise<z.ZodType<V> | string>;

/** Saves a new version, if the one it was made from is still the newest. */
export async function saveSetting<V>(
  what: Setting,
  formOf: FormOf<V>,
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
  const version = z.int().min(0).safeParse(sent.basedOn);
  if (!version.success) return no("unread");
  try {
    const result = await withWorkspace(member.workspaceId, async (tx) => {
      const form = await formOf(tx);
      if (typeof form === "string") return { problem: form };
      const next = form.safeParse(sent.next);
      return next.success
        ? save(tx, member, next.data, version.data)
        : "unread";
    });
    if (typeof result === "object") return result;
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
  formOf: FormOf<V>,
  preview: (tx: Tx, next: V, now: Date) => Promise<P>,
  sent: { workspace: unknown; next: unknown },
): Promise<P | Barred | null> {
  const member = await admin(sent.workspace);
  if (member === "forbidden") return null;
  if (typeof member === "string") return member;
  try {
    return await withWorkspace(member.workspaceId, async (tx) => {
      const form = await formOf(tx);
      if (typeof form === "string") return null;
      const next = form.safeParse(sent.next);
      return next.success ? preview(tx, next.data, new Date()) : null;
    });
  } catch (e) {
    logError(`preview ${what}`, e);
    return null;
  }
}
