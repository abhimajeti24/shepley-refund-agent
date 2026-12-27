"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { openSession } from "@/auth/guard";
import { openStore } from "@/auth/store-invite";
import { logError } from "@/lib/log";

/**
 * Opens the workspace of the store that whoever presses is invited for, and
 * leads there. Takes nothing from the browser: the sign-in says who, and their
 * invitation which store and which role. Gives what went wrong, or "".
 */
export async function openStoreAction(): Promise<string> {
  let came: Awaited<ReturnType<typeof openStore>> | "signed_out";
  try {
    const current = await openSession(await headers());
    came = current ? await openStore(current.user) : "signed_out";
  } catch (e) {
    logError("open store", e);
    return "The workspace wasn't opened. Try again.";
  }
  if (came === "signed_out") redirect("/sign-in?next=%2Fwelcome");
  // Taken back since the page loaded: it comes again, without this button.
  if (came === "not_invited") {
    refresh();
    return "";
  }
  // Also with a workspace, as an earlier press may have opened it.
  redirect("/asks");
}
