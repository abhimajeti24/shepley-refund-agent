import { owner } from "./db";

type State =
  | "working"
  | "waiting"
  | "executing"
  | "in_doubt"
  | "closed"
  | "taken_over";
let made = 0;

/**
 * Cases a shop already has, as rows alone. With `done` each has a proposal that
 * was carried out then, or that ended in the state `execution`.
 */
export async function past(
  ws: string,
  n: number,
  {
    state = "closed",
    done = null,
    execution = "done",
    opened = done ?? new Date(),
    sample = false,
  }: {
    state?: State;
    done?: Date | null;
    execution?: string;
    opened?: Date;
    sample?: boolean;
  } = {},
) {
  const ids = Array.from({ length: n }, () => `past${++made}`);
  await owner.query(
    `insert into cases (workspace_id, id, from_email, subject, message, state, created_at, replay)
     select $1, id, 'c1@example.com', 'Help', 'Please help.', $3, $4, $5
     from unnest($2::text[]) id`,
    [ws, ids, state, opened, sample ? { sample: "asks", turns: [] } : null],
  );
  if (!done) return ids;
  await owner.query(
    `insert into proposals (workspace_id, id, case_id, action, lines, clauses, reply, hash, author)
     select $1, 'pro_' || id, id, 'reply_only', '[]', '[]', 'Hello.', 'x', 'agent'
     from unnest($2::text[]) id`,
    [ws, ids],
  );
  await owner.query(
    `insert into executions (workspace_id, id, proposal_id, state, created_at, updated_at)
     select $1, 'exe_' || id, 'pro_' || id, $3, $4, $4
     from unnest($2::text[]) id`,
    [ws, ids, execution, done],
  );
  return ids;
}
