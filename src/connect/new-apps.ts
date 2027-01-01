import { takePlaces } from "@/lib/counted";
import { logError } from "@/lib/log";
import { mcpLimits } from "@/mcp/facts";

const DAY = 24 * 3_600_000;

/** What is said in place of an answer when there is no room, for /connect too. */
export const NO_ROOM = "no_room_today";

/**
 * Takes a place for an app that has no row yet, before its document is asked for.
 * Anybody can name one, signed in or not, and each leaves a row for a day at least. So one
 * address brings so many in a day, and the site takes so many in all. The days
 * are those of UTC.
 *
 * The place stays taken when the document turns out to be none. Or somebody could
 * have us ask for such documents all day, and wait five seconds for each.
 */
export async function roomForApp(address: string | null): Promise<boolean> {
  const now = new Date();
  const take = (key: string, most: number) =>
    takePlaces([{ key, most }], DAY, now);
  // First the address, so that nobody uses up the site's places alone. Those
  // without one share a count, as in the library.
  if (
    !(await take(`app:${address ?? "none"}`, mcpLimits.newAppsFromOneAddress))
  )
    return false;
  if (await take("app", mcpLimits.newAppsPerDay)) return true;
  // Once a day: whoever asks could fill the log too.
  if (await take("app-full", 1))
    logError(
      "AI apps",
      `no room for another new one today, after ${mcpLimits.newAppsPerDay}`,
    );
  return false;
}
