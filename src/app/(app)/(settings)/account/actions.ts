"use server";

import { eq } from "drizzle-orm";
import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { setAskMail } from "@/asks/mail";
import { AuthError, openSession, requireMember } from "@/auth/guard";
import { turnAway } from "@/auth/page";
import { endConnection } from "@/connect/connected";
import { organization, user } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { closeShop, leave, leaveAlone } from "@/leaving/close";
import { dropData, logError } from "@/lib/log";
import { storeOf } from "@/shop/store";
import { noReply } from "../../answers/no-reply";

/**
 * Deletes a guest and their shop now, not after its day. The cookie stays: its
 * session goes with the user, so it signs nobody in, and the library takes it
 * away the next time it is shown one. "left" is for the screen to load the
 * front page anew: after a redirect, the browser's way back would show the page
 * of what was deleted.
 */
export async function closeShopAction(): Promise<{ problem: string } | "left"> {
  const cookie = await headers();
  try {
    const current = await openSession(cookie);
    // Signed out already, by another tab or by the shop's own time running out.
    if (current) {
      if (!current.user.guest)
        return { problem: "Only a guest shop can be closed." };
      await closeShop(current.user.id);
    }
  } catch (e) {
    logError("closing a guest shop", e);
    // The session goes with the shop. Without one it is closed, and only its
    // runs have not heard: that is written down, and done later. When this look
    // fails too, nobody knows.
    const still = await openSession(cookie).catch(() => "unknown" as const);
    if (still === "unknown") return { problem: noReply };
    if (still) return { problem: "The shop didn't close. Try again." };
  }
  return "left";
}

const elsewhere = {
  problem: "You are signed in as someone else now. Reload the page.",
};
const unread = {
  problem: "That could not be read. Reload the page and try again.",
};

/** Who cannot delete the workspace, and in a sample shop not themselves either. */
const askAnAdmin = { problem: "An admin of this workspace can delete it." };

/**
 * After a deletion that failed: whether they are gone all the same, as an
 * earlier press may have gone through, or this one before it failed. Being
 * signed out alone does not say so.
 */
const stillThere = (userId: string): Promise<boolean | "unknown"> =>
  authDb
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, userId))
    .then(
      (found) => found.length > 0,
      () => "unknown" as const,
    );

/**
 * Deletes whoever presses it, and nobody and nothing else: the workspace of the
 * store stays. `userId` and "left" mean the same as below.
 */
export async function leaveAloneAction(
  userId: unknown,
): Promise<{ problem: string; why?: "stale" } | "left"> {
  if (typeof userId !== "string") return unread;
  try {
    const cookie = await headers();
    const member = await requireMember(cookie, "viewer", { fresh: true });
    if (member.userId !== userId) return elsewhere;
    if (!(await withWorkspace(member.workspaceId, storeOf))) return askAnAdmin;
    if ((await leaveAlone(userId)) === "last_admin")
      return {
        problem:
          "You are the only admin now, so nothing was deleted. Reload the page.",
      };
  } catch (e) {
    const code = e instanceof AuthError ? e.code : null;
    if (!code) logError("deleting an account", e);
    const still = await stillThere(userId);
    if (still === "unknown") return { problem: noReply };
    if (still) {
      if (code === "signed_out") redirect("/sign-in");
      if (code === "stale")
        return { why: code, problem: "To delete it, sign in again." };
      if (code === "no_workspace")
        return {
          problem: "This changed since you opened it. Reload the page.",
        };
      return { problem: "It wasn't deleted. Try again." };
    }
  }
  return "left";
}

/**
 * Deletes whoever presses it, with their workspace. `userId` is whose screen it
 * was pressed on, and `typed` the workspace's name as they typed it, or null on
 * the screen of someone who has no workspace. Both are only compared: the
 * sign-in alone decides who goes. The cookie stays, and "left" means the same,
 * as above.
 */
export async function leaveAction(
  userId: unknown,
  typed: unknown,
): Promise<{ problem: string; why?: "name" | "stale" } | "left"> {
  if (
    typeof userId !== "string" ||
    (typeof typed !== "string" && typed !== null)
  )
    return unread;
  const changed = {
    problem:
      "This changed since you opened the page, so this press deleted nothing. Reload the page.",
  };
  try {
    const cookie = await headers();
    const current = await openSession(cookie);
    if (!current) throw new AuthError("signed_out");
    if (current.user.id !== userId) return elsewhere;
    if (current.user.guest)
      return { problem: "A guest shop has its own button for this." };
    let workspaceId: string | null = null;
    if (typed !== null) {
      const member = await requireMember(cookie, "admin", { fresh: true });
      const [found] = await authDb
        .select({ name: organization.name })
        .from(organization)
        .where(eq(organization.id, member.workspaceId))
        .catch(dropData);
      // Deleted since the line above, by them or by someone else.
      if (!found) throw new AuthError("no_workspace");
      if (typed.trim() !== found.name.trim())
        return {
          why: "name",
          problem:
            "That isn't the workspace's name, so nothing was deleted. Capital letters count.",
        };
      workspaceId = member.workspaceId;
    }
    const done = await leave(userId, workspaceId);
    if (done === "changed") return changed;
    if (done === "forbidden") return askAnAdmin;
  } catch (e) {
    const code = e instanceof AuthError ? e.code : null;
    if (!code) logError("deleting an account", e);
    const still = await stillThere(userId);
    if (still === "unknown") return { problem: noReply };
    if (still) {
      if (code === "signed_out") redirect("/sign-in");
      if (code === "stale")
        return { why: code, problem: "To delete it, sign in again." };
      if (code === "forbidden") return askAnAdmin;
      if (code === "no_workspace") return changed;
      return { problem: "It wasn't deleted. Try again." };
    }
  }
  return "left";
}

/**
 * Someone turns their own mails on or off. The screen says whose switch it is,
 * which is only compared: the sign-in alone decides whose row changes. The page
 * comes back with the reply, and shows what is saved.
 */
export async function askMailAction(
  userId: unknown,
  on: unknown,
): Promise<{ problem: string } | undefined> {
  const forbidden = { problem: "Only approvers and admins get these mails." };
  try {
    const member = await requireMember(await headers());
    if (member.userId !== userId) return elsewhere;
    if (typeof on !== "boolean") return unread;
    if ((await setAskMail(member, on)) === "forbidden") return forbidden;
  } catch (e) {
    if (e instanceof AuthError) {
      turnAway(e);
      return forbidden;
    }
    logError("ask mail switch", e);
    return { problem: "Something went wrong. Try again." };
  }
  refresh();
}

/**
 * Ends somebody's own connection with the AI app at this address. `userId` is
 * whose screen it was pressed on, which is only compared: the sign-in alone
 * decides whose connection ends. An old sign-in will do, and no workspace is
 * needed, as this only takes away. One that is gone already is no error.
 */
export async function disconnectAction(
  userId: unknown,
  client: unknown,
): Promise<{ problem: string } | undefined> {
  try {
    const current = await openSession(await headers());
    if (!current) throw new AuthError("signed_out");
    if (current.user.id !== userId) return elsewhere;
    if (typeof client !== "string") return unread;
    await endConnection(current.user.id, client);
  } catch (e) {
    if (e instanceof AuthError) turnAway(e);
    logError("ending a connection", e);
    return { problem: "It wasn't disconnected. Try again." };
  }
  refresh();
}
