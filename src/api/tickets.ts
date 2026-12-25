import { eq } from "drizzle-orm";
import { z } from "zod";
import { openCase } from "@/agent/cases";
import { withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { isFull, oneAtATime, startCase } from "@/flows/start";

/** How much one ticket may hold, in characters, and its request in bytes. */
export const ticketLimits = {
  from: 254,
  subject: 200,
  message: 10_000,
  idempotencyKey: 200,
  bodyBytes: 65_536,
} as const;

/**
 * Postgres cannot store a NUL. Of half an emoji it would store something else,
 * and the same ticket sent again would look like another one.
 */
const storable = (text: string) => text.isWellFormed() && !text.includes("\0");

export const TicketForm: z.ZodType<{
  from: string;
  subject: string;
  message: string;
}> = z.strictObject({
  from: z
    .string()
    .trim()
    .max(ticketLimits.from)
    // What a browser's address field takes. Zod's own refuses real ones, such
    // as those with an & in them.
    .pipe(z.email({ pattern: z.regexes.html5Email })),
  subject: z.string().trim().min(1).max(ticketLimits.subject).refine(storable),
  message: z.string().min(1).max(ticketLimits.message).refine(storable),
});

/**
 * Opens a case for a ticket and starts its run, once for each idempotency key
 * of a shop: the same ticket again gives the same case, also when both arrive
 * at once. Another ticket under that key is "key_reused". "shop_full" when a
 * guest's shop has had all the cases it may.
 * Throws when the run does not start, or an earlier request left one that does
 * not begin. The case is stored then, and stays "working" with no run written
 * down: whoever sent it hears of the error and sends it again, until a run is
 * at work. A sample goes to a person instead, because nobody sends a sample
 * again.
 */
export async function openTicket(
  shop: { workspaceId: string; guest: boolean },
  ticket: z.infer<typeof TicketForm>,
  idempotencyKey: string,
): Promise<{ caseId: string; repeated: boolean } | "key_reused" | "shop_full"> {
  const { from: fromEmail, subject, message } = ticket;
  const { workspaceId, guest } = shop;
  const opened = await withWorkspace(workspaceId, async (tx) => {
    await oneAtATime(tx, workspaceId);
    // Before the count: a full shop still answers for the cases it has.
    const [earlier] = await tx
      .select({
        id: cases.id,
        fromEmail: cases.fromEmail,
        subject: cases.subject,
        message: cases.message,
        state: cases.state,
        runId: cases.runId,
      })
      .from(cases)
      .where(eq(cases.idempotencyKey, idempotencyKey));
    if (earlier) {
      const same =
        earlier.fromEmail === fromEmail &&
        earlier.subject === subject &&
        earlier.message === message;
      if (!same) return "key_reused";
      return {
        caseId: earlier.id,
        repeated: true,
        // In any other state a run has been at work, even if nobody wrote
        // down which.
        needsRun: earlier.state === "working" && !earlier.runId,
      };
    }
    if (await isFull(tx, shop)) return "shop_full";
    const caseId = await openCase(tx, { fromEmail, subject, message });
    await tx.update(cases).set({ idempotencyKey }).where(eq(cases.id, caseId));
    return { caseId, repeated: false, needsRun: true };
  });
  if (typeof opened === "string") return opened;
  const { caseId, repeated, needsRun } = opened;
  if (needsRun) await startCase(workspaceId, caseId, guest);
  return { caseId, repeated };
}
