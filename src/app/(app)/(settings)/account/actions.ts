"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { setAskMail } from "@/asks/mail";
import { AuthError, requireMember } from "@/auth/guard";
import { turnAway } from "@/auth/page";
import { auth } from "@/auth/server";
import { closeShop } from "@/leaving/close";
import { dropData, logError } from "@/lib/log";

/**
 * Deletes a guest and their shop now, not after its day. The cookie stays: its
 * session goes with the user, so it signs nobody in, and the library takes it
 * away the next time it is shown one.
 */
export async function closeShopAction(): Promise<
  { problem: string } | undefined
> {
  const cookie = await headers();
  const session = () =>
    auth.api.getSession({ headers: cookie }).catch(dropData);
  try {
    const current = await session();
    // Signed out already, by another tab or by the shop's own time running out.
    if (current) {
      if (!current.user.guest)
        return { problem: "Only a guest shop can be closed." };
      await closeShop(current.user.id);
    }
  } catch (e) {
    logError("closing a guest shop", e);
    // The session goes with the shop. Without one it is closed, and only its
    // runs have not heard: that is written down, and done later.
    if (await session().catch(() => true))
      return { problem: "The shop didn't close. Try again." };
  }
  redirect("/");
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
    if (member.userId !== userId)
      return {
        problem: "You are signed in as someone else now. Reload the page.",
      };
    if (typeof on !== "boolean")
      return {
        problem: "That could not be read. Reload the page and try again.",
      };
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
