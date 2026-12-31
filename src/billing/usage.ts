import {
  and,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Tx } from "@/db/client";
import { cases, executions, proposals } from "@/db/schema";
import { type PlanName, plans } from "./plans";
import { billing } from "./razorpay";

const nameOf = new Intl.DateTimeFormat("en-GB", {
  month: "long",
  timeZone: "UTC",
});

/** The month of `now` in UTC. `to` is the first moment after it. */
export function month(now: Date): { from: Date; to: Date; name: string } {
  const start = (later: number) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + later));
  return { from: start(0), to: start(1), name: nameOf.format(now) };
}

/**
 * What a plan counts: the cases that closed in the month of `now`, by when their
 * action or reply was carried out, and those open now, whenever they came. Not
 * the samples, nor what a person took over or has to look at. Together they are
 * what is used, so a case that closes in its place changes nothing.
 * One query, so that a case which closes meanwhile is in one of the two.
 * ponytail: it reads every case and execution the shop ever had: 3 ms for a year
 * of a full Team, 20 ms for five. After that, an index by state and time.
 * ponytail: a deleted workspace takes its count along, so a new one starts at
 * none. That costs a new sign-up and all their data.
 */
export async function usage(
  tx: Tx,
  now: Date,
): Promise<{ closed: number; open: number }> {
  const { from, to } = month(now);
  const carriedOut = tx
    .select({ id: proposals.caseId })
    .from(executions)
    .innerJoin(
      proposals,
      and(
        eq(proposals.workspaceId, executions.workspaceId),
        eq(proposals.id, executions.proposalId),
      ),
    )
    .where(
      and(
        eq(executions.state, "done"),
        // When it was done. Only a try that overlapped it can set this again.
        gte(executions.updatedAt, from),
        lt(executions.updatedAt, to),
      ),
    );
  const closed = sql`${cases.state} = 'closed'`;
  const [found] = await tx
    .select({
      closed: sql<number>`count(*) filter (where ${closed})`.mapWith(Number),
      open: sql<number>`count(*) filter (where not ${closed})`.mapWith(Number),
    })
    .from(cases)
    .where(
      and(
        isNull(cases.replay),
        or(
          notInArray(cases.state, ["closed", "taken_over", "in_doubt"]),
          and(closed, inArray(cases.id, carriedOut)),
        ),
      ),
    );
  return found;
}

/**
 * What to say when nothing more fits this plan in the month of `now`. Open cases
 * take their places into the next month, so where they fill the plan alone its
 * first day promises nothing. Closing them frees none before that. A larger plan
 * is named only where it takes one more now, and this shop can have it.
 */
export function whenFull(
  plan: PlanName,
  now: Date,
  { closed, open }: { closed: number; open: number },
  /** Whether Team is for this shop. */
  teamToHave: boolean,
): string {
  const { cases: most } = plans[plan];
  const { to, name } = month(now);
  const larger =
    teamToHave &&
    billing.ready &&
    Object.values(plans).some((p) => p.cases > closed + open);
  const day = `from 1 ${nameOf.format(to)} (UTC)`;
  return open < most
    ? `This workspace has used the ${most} cases of its plan for ${name}. New tickets are taken again ${day}${larger ? ", or on a larger plan" : ""}.`
    : `This workspace has ${open} open cases, and its plan covers ${most} in a month. New tickets are taken again ${larger ? "on a larger plan, or " : ""}${day} if fewer than ${most} are open then.`;
}
