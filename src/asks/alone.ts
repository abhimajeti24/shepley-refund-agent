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
 * Goes through the questions of a case in order, for as long as each was asked
 * only because the shop is a real one. Shepley would have acted alone where the
 * first that a person answered is among these. They decided otherwise where any
 * answer among these is not a plain yes, or is a yes that was taken back: after a
 * yes the order can change, and then the same is asked again. A question with
 * another rule ends this. After nothing but yeses, such a case counts as neither.
 * After another answer it is there because of that, and hides nothing.
 */
export async function aloneIn(tx: Tx): Promise<Alone> {
  const { rows } = await tx.execute<Alone>(sql`
    with asked as (
      select a.case_id, a.rule, a.created_at as at, d.choice, p.action,
        count(*) filter (where a.rule <> 'real_shop') over earlier as others,
        lag(d.choice) over earlier as before
      from asks a
      left join decisions d on d.ask_id = a.id
      left join proposals p on p.id = a.proposal_id
      window earlier as (partition by a.case_id order by a.created_at)
    ), judged as (
      select
        (array_agg(action not in (${byStaff}) order by at)
          filter (where choice is not null))[1] as possible,
        max(others) = 0 as nothing_else,
        bool_or(others = 0 and choice <> 'approve'
          or others = 1 and rule = 'undone' and before = 'approve') as otherwise
      from asked group by case_id having count(choice) > 0
    )
    select count(*)::int as cases,
      (count(*) filter (where possible and (nothing_else or otherwise)))::int as alone,
      (count(*) filter (where possible and otherwise))::int as otherwise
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
