import type { Tx } from "@/db/client";
import { cases } from "@/db/schema";
import { newestLimits, startingLimits } from "@/gate/limits";
import { builtIn } from "./policy";
import { type Store, storeOf } from "./store";

/** What an admin does before a store's workspace takes tickets. */
export type Step = "connect" | "policy" | "limits";

/** The steps of this store in their order, and which are done. None in a sample shop. */
async function firstSteps(
  tx: Tx,
  store: Store | null,
): Promise<{ step: Step; done: boolean }[]> {
  if (!store) return [];
  const { state, currency, policyConfirmedAt } = store;
  const steps: { step: Step; done: boolean }[] = [
    // Not while it is lost either: the words of such a ticket would soon be
    // deleted, and its case could not go to the crew once it is connected again.
    { step: "connect", done: state === "connected" },
    { step: "policy", done: policyConfirmedAt !== null },
  ];
  // Before it was connected nobody knows whether it needs limits of its own.
  if (currency && startingLimits(currency).unset) {
    const { version } = await newestLimits(tx);
    steps.push({ step: "limits", done: version !== builtIn.limitsVersion });
  }
  return steps;
}

/** The same for a screen, which also says what there was before. */
export async function setUp(tx: Tx, store: Store | null) {
  const steps = await firstSteps(tx, store);
  const ready = steps.every((s) => s.done);
  return {
    steps,
    ready,
    /** Whether there were tickets. */
    again: !ready && (await tx.$count(cases)) > 0,
    /** Whether the store was connected, and is no more. */
    over: store?.state === "lost" || store?.state === "removed",
  };
}

/** What has to be done before this workspace takes a ticket. */
export const missing = async (tx: Tx): Promise<Step[]> =>
  (await firstSteps(tx, await storeOf(tx)))
    .filter((s) => !s.done)
    .map((s) => s.step);
