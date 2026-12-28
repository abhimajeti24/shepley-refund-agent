import type { Tx } from "@/db/client";
import { newestLimits, startingLimits } from "@/gate/limits";
import { builtIn } from "./policy";
import { type Store, storeOf } from "./store";

/** What an admin does once, before a store's workspace takes tickets. */
export type Step = "connect" | "policy" | "limits";

/** The steps of this store in their order, and which are done. None in a sample shop. */
export async function firstSteps(
  tx: Tx,
  store: Store | null,
): Promise<{ step: Step; done: boolean }[]> {
  if (!store) return [];
  const { state, currency, policyConfirmedAt } = store;
  const steps: { step: Step; done: boolean }[] = [
    // Tickets of a store that is lost go to a person, so it still takes them.
    { step: "connect", done: state === "connected" || state === "lost" },
    { step: "policy", done: policyConfirmedAt !== null },
  ];
  // Before it was connected nobody knows whether it needs limits of its own.
  if (currency && startingLimits(currency).unset) {
    const { version } = await newestLimits(tx);
    steps.push({ step: "limits", done: version !== builtIn.limitsVersion });
  }
  return steps;
}

/** What has to be done before this workspace takes a ticket. */
export const missing = async (tx: Tx): Promise<Step[]> =>
  (await firstSteps(tx, await storeOf(tx)))
    .filter((s) => !s.done)
    .map((s) => s.step);
