import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { asks, decisions, type proposals } from "@/db/schema";

type Made = Pick<typeof proposals.$inferSelect, "author" | "caseId">;

/** Whether a person made this proposal, and not the crew or the single agent. */
export const byPerson = ({ author }: Pick<Made, "author">) =>
  author !== "crew" && author !== "agent";

/**
 * Whether a person chose all of it, on a ticket nobody had drafted. What asks
 * about it later can be an undo, a refusal of the shop or the gate, so it goes
 * by the ask they finished and not by the newest one's rule.
 */
export async function byHand(tx: Tx, p: Made | undefined): Promise<boolean> {
  if (!p || !byPerson(p)) return false;
  const [finished] = await tx
    .select({ id: asks.id })
    .from(asks)
    .innerJoin(
      decisions,
      and(
        eq(decisions.workspaceId, asks.workspaceId),
        eq(decisions.askId, asks.id),
        eq(decisions.choice, "change"),
      ),
    )
    .where(and(eq(asks.caseId, p.caseId), isNull(asks.proposalId)))
    .limit(1);
  return finished !== undefined;
}
