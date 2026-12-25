"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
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
