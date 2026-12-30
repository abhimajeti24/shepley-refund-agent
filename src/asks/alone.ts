import { sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { actionNames, plural } from "@/lib/format";
import type { Proposal } from "@/shop/actions";
import { doneByHand } from "@/shop/by-hand";

// In a real shop a person approves everything. This is what an admin reads to
// see how often that person said what Shepley would have done by itself.

export type Alone = {
  /** Cases that a person has answered. */
  cases: number;
  /** Those of them that Shepley would have done alone. */
  alone: number;
  /** Those of these where a person did not just say yes. */
  otherwise: number;
};

/** What Shepley does in no store, so it would not have done it alone either. */
const byStaff = sql.join(
  (Object.keys(actionNames) as Proposal["action"][])
    .filter(doneByHand)
    .map((action) => sql`${action}`),
  sql`, `,
);

/**
 * Counts by the first question of a case that a person answered. Shepley would
 * have acted alone where that question, and every one before it, was asked only
 * because the shop is a real one. Whatever became of a plain yes after that has a
 * question with a rule of its own, and such a case counts as neither. But after a
 * no, or a yes that was taken back, the next question is there because of that, so
 * it does not hide that the person decided otherwise.
 */
export async function aloneIn(tx: Tx): Promise<Alone> {
  const { rows } = await tx.execute<Alone>(sql`
    with asked as (
      select a.case_id, a.rule, a.created_at as at, d.choice, p.action,
        min(a.created_at) filter (where d.choice is not null)
          over (partition by a.case_id) as answered,
        lag(a.created_at) over (partition by a.case_id order by a.created_at) as before
      from asks a
      left join decisions d on d.ask_id = a.id
      left join proposals p on p.id = a.proposal_id
    ), judged as (
      select
        bool_and(rule = 'real_shop') filter (where at <= answered)
          and bool_and(action not in (${byStaff})) filter (where at = answered) as passed,
        bool_and(rule = 'real_shop') as nothing_else,
        bool_or(at = answered and choice <> 'approve'
          or before = answered and rule = 'undone') as otherwise
      from asked where answered is not null group by case_id
    )
    select count(*)::int as cases,
      (count(*) filter (where passed and (nothing_else or otherwise)))::int as alone,
      (count(*) filter (where passed and otherwise))::int as otherwise
    from judged`);
  return rows[0];
}

/** The same for the store's card. Nothing before there is one such case. */
export function aloneWords({ cases, alone, otherwise }: Alone): string | null {
  if (!alone) return null;
  const who = !otherwise
    ? "Nobody"
    : alone === 1
      ? "A person"
      : `In ${otherwise} of them a person`;
  return `Shepley would have done ${alone} of ${plural(cases, "case")} alone. ${who} decided otherwise. Only cases that a person has answered count.`;
}
