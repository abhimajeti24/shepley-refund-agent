"use server";

import { logError } from "@/lib/log";
import { beginConnect } from "@/shopify/access";
import { admin } from "../(settings)/save-setting";

/**
 * Begins a connection, for an admin who signed in lately. Gives the address at
 * Shopify and does not lead there: the page's policy lets no form end at
 * another site.
 */
export async function connectAction(_: unknown, form: FormData) {
  const member = await admin(form.get("workspace"));
  if (typeof member === "string") return member;
  try {
    return { url: await beginConnect(member) };
  } catch (e) {
    logError("connect a store", e);
    return "failed";
  }
}
