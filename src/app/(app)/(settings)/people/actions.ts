"use server";

import { refresh } from "next/cache";
import { hasLeft } from "@/auth/guard";
import { removeMember } from "@/leaving/close";
import { logError } from "@/lib/log";
import { admin, type Barred } from "../save-setting";

/**
 * An admin takes somebody out of the workspace the screen was made for, with a
 * sign-in from the last 24 hours. The page comes back with the reply, and shows
 * who is in it now.
 */
export async function removeAction(
  workspace: unknown,
  userId: unknown,
): Promise<
  Awaited<ReturnType<typeof removeMember>> | Barred | "failed" | "lost"
> {
  const by = await admin(workspace);
  if (typeof by === "string") return by;
  if (typeof userId !== "string") return "gone";
  try {
    const result = await removeMember(by, userId);
    refresh();
    return result;
  } catch (e) {
    logError("removing somebody", e);
    // The connection can be lost once it is done. When this look fails too,
    // nobody knows.
    const gone = await hasLeft({ ...by, userId }).catch(() => null);
    if (gone) refresh();
    return gone === null ? "lost" : gone ? "ok" : "failed";
  }
}
