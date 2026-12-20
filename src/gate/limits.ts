import { desc } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { limits as saved } from "@/db/schema";
import type { Proposal } from "@/shop/actions";
import { limits as policy } from "@/shop/policy";

export type Action = Proposal["action"];
export type Limits = Record<
  Action,
  { maxCents: number | null; alwaysAsk: boolean }
> & {
  volume: { customerActions90d: number; workspaceDailyCents: number };
};

const own = (maxCents: number | null) => ({ maxCents, alwaysAsk: false });
/** The policy's limits, until a shop saves its own. */
export const defaultLimits: Limits = {
  refund: own(policy.refund),
  store_credit: own(policy.store_credit),
  replacement: own(policy.replacement),
  cancel_order: own(policy.cancel_order),
  return_label: own(null),
  reply_only: own(null),
  volume: { customerActions90d: 3, workspaceDailyCents: 50_000 },
};

/** The newest saved version for this workspace, over the defaults. */
export async function currentLimits(tx: Tx): Promise<Limits> {
  const [latest] = await tx
    .select({ values: saved.values })
    .from(saved)
    .orderBy(desc(saved.version))
    .limit(1);
  return { ...defaultLimits, ...(latest?.values as Partial<Limits>) };
}
