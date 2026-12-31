import type { AuthTx, Tx } from "@/db/client";
import { siteStop } from "@/db/schema";

/**
 * Whether the owner of the site has stopped every real shop, with `pnpm stop`.
 * It says so in a sample shop too, which nothing there heeds: no model works
 * for one.
 */
export async function siteStopped(tx: Tx | AuthTx): Promise<boolean> {
  return (await tx.$count(siteStop)) > 0;
}
