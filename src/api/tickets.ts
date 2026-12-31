import { eq } from "drizzle-orm";
import { z } from "zod";
import { openCase } from "@/agent/cases";
import { type PlanName, plans } from "@/billing/plans";
import { noStoreForTeam, planNow } from "@/billing/subscription";
import { usage, whenFull } from "@/billing/usage";
import { withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { isFull, oneAtATime, startCase } from "@/flows/start";
import { missing } from "@/shop/ready";
import { storeOf } from "@/shop/store";
import { ticketLimits } from "./facts";

export { ticketLimits };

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

/** What tells a repeat from a new ticket. */
export const TicketKey: z.ZodType<string> = z
  .string()
  .min(1)
  .max(ticketLimits.idempotencyKey)
  .regex(/^[\x20-\x7e]+$/);

type Shop = { workspaceId: string; guest: boolean };
type Ticket = z.infer<typeof TicketForm>;
type No =
  | "not_ready"
  | "key_reused"
  | "shop_full"
  | { refused: "plan_full"; message: string };

/**
 * Finds the case of a ticket or stores one, if a shop on `plan` has a place
 * left. Under the lock, so that two at once cannot both have the last one.
 */
const findOrStore = (
  { workspaceId, guest }: Shop,
  { from: fromEmail, subject, message }: Ticket,
  idempotencyKey: string,
  plan: PlanName,
): Promise<{ caseId: string; repeated: boolean; needsRun: boolean } | No> =>
  withWorkspace(workspaceId, async (tx) => {
    await oneAtATime(tx, workspaceId);
    // Before the counts: a full shop still answers for the cases it has.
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
    if ((await missing(tx)).length) return "not_ready";
    if (await isFull(tx, { guest })) return "shop_full";
    // The clock that also says when a case closed. Read under the lock, whose
    // wait can end in the next month.
    const now = new Date();
    const used = await usage(tx, now);
    if (used.closed + used.open >= plans[plan].cases)
      return {
        refused: "plan_full",
        message: whenFull(plan, now, used, !noStoreForTeam(await storeOf(tx))),
      };
    const caseId = await openCase(tx, { fromEmail, subject, message });
    await tx.update(cases).set({ idempotencyKey }).where(eq(cases.id, caseId));
    return { caseId, repeated: false, needsRun: true };
  });

/**
 * Opens a case for a ticket and starts its run, once for each idempotency key
 * of a shop: the same ticket again gives the same case, also when both arrive
 * at once. Another ticket under that key is "key_reused". "not_ready" until an
 * admin has set up the workspace of a store, and while that store is no longer
 * connected, "shop_full" when a guest's shop has had all the cases it may,
 * "plan_full" with the words for it when the plan's number for this month is
 * used up: then nothing is stored.
 * Throws when the plan cannot be read, with nothing stored either, and when the
 * run does not start, or an earlier request left one that does not begin. The
 * case is stored then, and stays "working" with no run written down until the
 * same ticket comes again and a run is at work. The shop's own system sends it
 * again by itself. Staff are told to, and may not. A sample goes to a person
 * instead, because nobody sends a sample again.
 */
export async function openTicket(
  shop: Shop,
  ticket: Ticket,
  idempotencyKey: string,
): Promise<{ caseId: string; repeated: boolean } | No> {
  const { workspaceId, guest } = shop;
  let opened = await findOrStore(shop, ticket, idempotencyKey, "sandbox");
  // Every plan covers what Sandbox does, so only now does the plan matter. To
  // read it can mean to wait for Razorpay: not for a repeat, nor under the lock.
  if (typeof opened === "object" && "refused" in opened) {
    const plan = await planNow(workspaceId, new Date());
    if (plan !== "sandbox")
      opened = await findOrStore(shop, ticket, idempotencyKey, plan);
  }
  if (typeof opened === "string" || "refused" in opened) return opened;
  const { caseId, repeated, needsRun } = opened;
  if (needsRun) {
    // What a run stores holds what the customer wrote. Of a store's, and of a
    // guest's, the host keeps none of it once the run has ended.
    const forget =
      guest || (await withWorkspace(workspaceId, storeOf)) !== null;
    await startCase(workspaceId, caseId, forget);
  }
  return { caseId, repeated };
}
