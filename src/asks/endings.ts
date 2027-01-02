import { and, eq, exists, gte, lt, sql } from "drizzle-orm";
import { month } from "@/billing/usage";
import type { Tx } from "@/db/client";
import {
  answerUses,
  asks,
  cases,
  decisions,
  executions,
  proposals,
} from "@/db/schema";

/** How a case ended: whether a person had to say something, now or earlier. */
export type Ending = "alone" | "remembered" | "person" | "taken_over";

/**
 * The cases that ended in the month of `now`, by how. Samples are among them,
 * unlike in what a plan counts: this tells what Shepley did here. A case that a
 * person had a say in counts as theirs, also where a saved answer helped.
 */
export async function endings(
  tx: Tx,
  now: Date,
): Promise<Record<Ending, number>> {
  const { from, to } = month(now);
  const decided = tx
    .select({ one: sql`1` })
    .from(decisions)
    .innerJoin(asks, eq(asks.id, decisions.askId))
    .where(eq(asks.caseId, cases.id));
  const remembered = tx
    .select({ one: sql`1` })
    .from(answerUses)
    .where(eq(answerUses.proposalId, proposals.id));
  const how = sql<Ending>`case when ${exists(decided)} then 'person' when ${exists(remembered)} then 'remembered' else 'alone' end`;
  const closed = await tx
    .select({ how })
    .from(executions)
    .innerJoin(proposals, eq(proposals.id, executions.proposalId))
    .innerJoin(cases, eq(cases.id, proposals.caseId))
    .where(
      and(
        eq(executions.state, "done"),
        eq(cases.state, "closed"),
        gte(executions.updatedAt, from),
        lt(executions.updatedAt, to),
      ),
    );
  const taken = await tx
    .selectDistinct({ id: cases.id })
    .from(decisions)
    .innerJoin(asks, eq(asks.id, decisions.askId))
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .where(
      and(
        eq(decisions.choice, "take_over"),
        eq(cases.state, "taken_over"),
        gte(decisions.createdAt, from),
        lt(decisions.createdAt, to),
      ),
    );
  const count = (ending: Ending) =>
    closed.filter((c) => c.how === ending).length;
  return {
    alone: count("alone"),
    remembered: count("remembered"),
    person: count("person"),
    taken_over: taken.length,
  };
}
