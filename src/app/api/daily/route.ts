import { handleSchedule } from "@vercel/schedules";
import { daily } from "@/daily/daily";

/** The most this plan allows. `daily` ends a minute before it by its own clock. */
export const maxDuration = 300;

/**
 * Vercel calls this once a day, as vercel.json says, and lets nobody else reach
 * it. The headers it looks for can be made up, so `daily` itself makes sure that
 * calling it more often does no harm. The answer says nothing of what was done.
 */
export const POST = handleSchedule(async () => {
  await daily(new Date());
});
