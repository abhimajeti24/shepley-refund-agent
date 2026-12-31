import Anthropic from "@anthropic-ai/sdk";
import type { Question } from "@/asks/question";
import { billing } from "@/billing/razorpay";
import { planNow } from "@/billing/subscription";
import { withWorkspace } from "@/db/client";
import { env } from "@/lib/env";
import { siteStopped } from "@/shop/site-stop";
import { storeOf } from "@/shop/store";
import type { Full } from "./allowance";
import { metered } from "./metered";
import type { ModelClient } from "./run";

/** Why no model works a case, and what a person reads who gets it instead. */
export type NoModel = Pick<Question, "rule" | "question">;

const NONE: NoModel = {
  rule: "model_unavailable",
  question: "No model is connected here, so this one is yours.",
};
// Rules of their own, as these pass: a no then brings the case back to the crew.
// Each can be read days later, and can come in the middle of a case, so it says
// how it was when the crew needed a model.
const STOPPED: NoModel = {
  rule: "ai_stopped",
  question:
    "Shepley's AI was stopped when this case needed it, so this one is yours.",
};
const NO_PLAN: NoModel = {
  rule: "no_allowance",
  question:
    "This shop's plan had no AI when this case needed it, so this one is yours.",
};
const USED_UP: NoModel = {
  rule: "no_allowance",
  question:
    "The month's AI was used up when this case needed it, so this one is yours.",
};
/** The same when it is a call in the middle of a case that may not be made. */
export const heldBack: Record<Full, NoModel> = {
  stopped: STOPPED,
  // Nobody learns what the other shops use.
  shop_full: USED_UP,
  site_full: USED_UP,
};

/**
 * The client for a round of a case, or why there is none. The only place that
 * makes one, and every call of it is booked first. Anyone can send a ticket, so
 * a key is not enough to spend with it: only a connected store with Team gets
 * one. Can ask Razorpay, so never call it inside a transaction.
 */
export async function modelFor(
  workspaceId: string,
): Promise<ModelClient | NoModel> {
  if (env.LIVE_MODEL !== "on" || !process.env.ANTHROPIC_API_KEY) return NONE;
  const { store, stopped } = await withWorkspace(workspaceId, async (tx) => ({
    store: await storeOf(tx),
    stopped: await siteStopped(tx),
  }));
  // A sample shop never has one, stopped or not, and nobody asks for its plan.
  if (store?.state !== "connected") return NONE;
  if (stopped) return STOPPED;
  // Where no payments are set up, a row is left of some that were.
  if (!billing.ready || (await planNow(workspaceId, new Date())) !== "team")
    return NO_PLAN;
  // A call that the library repeats by itself would not be booked.
  return metered(new Anthropic({ maxRetries: 0 }), workspaceId);
}
