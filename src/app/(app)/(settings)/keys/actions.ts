"use server";

import { refresh } from "next/cache";
import { makeKey, revokeKey } from "@/api/keys";
import { logError } from "@/lib/log";
import { admin, type Barred } from "../save-setting";

/**
 * Makes a key for the shop the screen was made for, and gives its text to this
 * one reply. The page is not read again with it: should that fail, an error
 * screen would stand where the key was to be seen.
 */
export async function makeKeyAction(
  workspace: unknown,
  name: unknown,
): Promise<Awaited<ReturnType<typeof makeKey>> | Barred | "failed"> {
  const member = await admin(workspace);
  if (typeof member === "string") return member;
  if (typeof name !== "string") return "bad_name";
  try {
    return await makeKey(member, name);
  } catch (e) {
    logError("make a key", e);
    return "failed";
  }
}

/** Stops a key at once, however old the sign-in is: that must never wait. */
export async function revokeKeyAction(
  workspace: unknown,
  id: unknown,
): Promise<Awaited<ReturnType<typeof revokeKey>> | Barred | "failed"> {
  const member = await admin(workspace, { fresh: false });
  if (typeof member === "string") return member;
  if (typeof id !== "string") return "not_found";
  try {
    const result = await revokeKey(member, id);
    // Revoked by someone else meanwhile, it stands in the list with its date.
    refresh();
    return result;
  } catch (e) {
    logError("revoke a key", e);
    return "failed";
  }
}
