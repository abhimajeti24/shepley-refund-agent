import { expect, test } from "vitest";
import { endings } from "@/asks/endings";
import { withWorkspace } from "@/db/client";
import { recordUses } from "@/memory/answers";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { past } from "./helpers/cases";
import { bareWorkspace, owner } from "./helpers/db";

const now = new Date("2026-12-15T12:00:00Z");
const before = new Date("2026-11-30T23:59:59.999Z");

/** A person answered a question on this case. */
async function decided(ws: string, caseId: string, choice: string, at = now) {
  await owner.query(
    `insert into asks (workspace_id, id, case_id, rule, question, found, would_do, created_at)
     values ($1, 'ask_' || $2, $2, 'policy_silent', 'What now?', '[]', '', $3)`,
    [ws, caseId, at],
  );
  await owner.query(
    `insert into decisions (workspace_id, ask_id, choice, user_id, created_at)
     values ($1, 'ask_' || $2, $3, 'u1', $4)`,
    [ws, caseId, choice, at],
  );
}

test("each case that ended this month counts once, by who settled it", async () => {
  const ws = await bareWorkspace();
  await past(ws, 2, { done: now });
  // Samples too: a sample shop has nothing else to show.
  await past(ws, 1, { done: now, sample: true });
  const [saved, both] = await past(ws, 2, { done: now });
  await withWorkspace(ws, async (tx) => {
    const answerId = await seedAnswer(tx, lateYes, now);
    const facts = {
      daysSinceOrder: 34,
      daysSinceDelivery: 15,
      daysLate: 9,
      finalSale: false,
      categories: ["tents"],
      orderStatus: "delivered",
      intent: "damaged_or_wrong" as const,
    };
    for (const id of [saved, both])
      await recordUses(tx, id, `pro_${id}`, [{ answerId, facts }]);
  });
  // A person had a say in it, so it did not end on the answer alone.
  await decided(ws, both, "approve");
  const [taken, takenBefore] = await past(ws, 2, { state: "taken_over" });
  await decided(ws, taken, "take_over");
  await decided(ws, takenBefore, "take_over", before);
  // None of these ended in December.
  await past(ws, 1, { done: before });
  await past(ws, 1, { state: "waiting" });
  await past(ws, 1, { state: "in_doubt", done: now, execution: "in_doubt" });

  expect(await withWorkspace(ws, (tx) => endings(tx, now))).toEqual({
    alone: 3,
    remembered: 1,
    person: 1,
    taken_over: 1,
  });
});
