import { onTestFinished } from "vitest";
import { env } from "@/lib/env";

/** Looks like a live key, and is none. */
export const LIVE_KEY = "rzp_live_EXAMPLE00000000";

/**
 * From here to the end of this test payments are real by the settings, as on the
 * live site once it has live keys. Nothing here leads to Razorpay.
 */
export function liveKeys() {
  const before = env.RAZORPAY_KEY_ID;
  env.RAZORPAY_KEY_ID = LIVE_KEY;
  onTestFinished(() => {
    env.RAZORPAY_KEY_ID = before;
  });
}
