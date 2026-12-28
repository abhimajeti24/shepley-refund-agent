import { and, exists, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { cases, stores } from "@/db/schema";
import { KEPT } from "./kept";

/** By the clock of the database, which the function goes by too. */
export const hoursAgo = (hours: number) =>
  sql`now() - ${hours} * interval '1 hour'`;

/** The states in which nothing goes on. */
export const ENDED = ["closed", "taken_over"] as const;

/** When the last thing happened in a case. */
const lastThing = sql`greatest(${cases.createdAt},
  (select max(e.created_at) from case_events e where e.case_id = ${cases.id}),
  (select max(greatest(a.created_at, d.created_at)) from asks a
    left join decisions d on d.ask_id = a.id where a.case_id = ${cases.id}),
  (select max(greatest(x.created_at, x.updated_at)) from executions x
    join proposals p on p.id = x.proposal_id where p.case_id = ${cases.id}))`;

/** Whether `blank_case` would delete it, for a query on the cases of one workspace. */
export const isDue = (tx: Tx) =>
  and(
    isNull(cases.blankedAt),
    // Without a row in stores it is a sample shop.
    exists(
      tx
        .select({ id: stores.workspaceId })
        .from(stores)
        .where(
          or(
            lt(stores.removedAt, hoursAgo(KEPT.removedHours)),
            lt(stores.lostAt, hoursAgo(KEPT.lostDays * 24)),
            and(
              inArray(cases.state, [...ENDED]),
              lt(lastThing, hoursAgo(KEPT.endedDays * 24)),
            ),
          ),
        ),
    ),
  );
