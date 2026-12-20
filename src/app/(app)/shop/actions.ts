"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { requireMember } from "@/auth/guard";
import { logError } from "@/lib/log";
import { seedSampleShop } from "@/shop/seed";

/** Fills an empty shop. Takes nothing from the browser: the session decides which shop. */
export async function fillShop(): Promise<"failed" | undefined> {
  try {
    const member = await requireMember(await headers(), "admin");
    await seedSampleShop(member.workspaceId);
  } catch (e) {
    logError("fill shop", e);
    return "failed";
  }
  refresh();
}
