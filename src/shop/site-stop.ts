import type { AuthTx, Tx } from "@/db/client";
import { siteStop } from "@/db/schema";

/**
 * Whether the owner of the site has stopped every real shop, with `pnpm stop`.
 * It says so in a sample shop too, where only a call to a real model heeds it.
 */
export async function siteStopped(tx: Tx | AuthTx): Promise<boolean> {
  return (await tx.$count(siteStop)) > 0;
}
