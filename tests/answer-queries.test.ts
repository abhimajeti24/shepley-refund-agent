import { eq, sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { type Tx, withWorkspace } from "@/db/client";
import {
  answers,
  asks,
  cases,
  decisions,
  executions,
  proposals,
} from "@/db/schema";
import { recordUses } from "@/memory/answers";
import { answerDetail, everUsed, listAnswers, usedOn } from "@/memory/queries";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { bareWorkspace } from "./helpers/db";
import { savePolicy } from "./helpers/shop";

const workspaceId = sql<string>`current_setting('app.workspace_id', true)`;
const now = new Date();
const facts = {
  daysSinceOrder: 34,
  daysSinceDelivery: 15,
  daysLate: 9,
  finalSale: false,
  categories: ["tents"],
  orderStatus: "delivered",
  intent: "damaged_or_wrong" as const,
};
type State = (typeof executions.$inferSelect)["state"];

/** A case whose draft relied on this answer. Null: nothing was begun. */
async function use(tx: Tx, answerId: string, id: string, state: State | null) {
  await tx.insert(cases).values({
    workspaceId,
    id,
    fromEmail: "c@example.com",
    subject: `About ${id}`,
    message: "Please help.",
    state: state === "done" ? "closed" : "working",
  });
  await tx.insert(proposals).values({
    workspaceId,
    id: `p_${id}`,
    caseId: id,
    action: "reply_only",
    lines: [],
    clauses: [],
    reply: "Hello.",
    hash: id,
    author: "crew",
  });
  await recordUses(tx, id, `p_${id}`, [{ answerId, facts }]);
  if (state)
    await tx
      .insert(executions)
      .values({ workspaceId, id: `e_${id}`, proposalId: `p_${id}`, state });
}
/** The same answer again, edited. */
async function edit(tx: Tx, id: string) {
  const [old] = await tx.select().from(answers).where(eq(answers.id, id));
  await tx
    .update(answers)
    .set({ retiredAt: now, retiredBy: "u1" })
    .where(eq(answers.id, id));
  const [made] = await tx
    .insert(answers)
    .values({ ...old, id: undefined, replaces: id })
    .returning({ id: answers.id });
  return made.id;
}

test("only a use whose action went out, or may have, is shown and counted", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    const id = await seedAnswer(tx, lateYes, now);
    await use(tx, id, "none", null);
    for (const state of [
      "pending",
      "refused",
      "undone",
      "in_doubt",
      "done",
    ] as const)
      await use(tx, id, state, state);

    const detail = await answerDetail(tx, id, now);
    expect(detail?.uses.map((u) => u.caseId).sort()).toEqual([
      "done",
      "in_doubt",
    ]);
    expect(detail?.uses).toContainEqual({
      caseId: "done",
      subject: "About done",
      at: expect.any(Date),
      state: "closed",
    });
    const [listed] = await listAnswers(tx, now);
    expect(listed).toMatchObject({ id, stops: [], uses: 2 });
    expect(await usedOn(tx, "done")).toMatchObject([
      { answer: { id }, at: expect.any(Date) },
    ]);
    expect(await usedOn(tx, "in_doubt")).toHaveLength(1);
    for (const caseId of ["none", "pending", "refused", "undone"])
      expect(await usedOn(tx, caseId)).toEqual([]);
  });
});

test("an answer has worked once a case that used it is closed", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    const id = await seedAnswer(tx, lateYes, now);
    expect(await everUsed(tx)).toBe(false);
    await use(tx, id, "pending", "pending");
    expect(await everUsed(tx)).toBe(false);
    await use(tx, id, "done", "done");
    expect(await everUsed(tx)).toBe(true);
  });
});

test("a use does not count once a person approved or changed to that same draft", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    const id = await seedAnswer(tx, lateYes, now);
    for (const choice of ["approve", "change", "decline"] as const) {
      await use(tx, id, choice, "done");
      const proposalId = `p_${choice}`;
      await tx.insert(asks).values({
        workspaceId,
        id: `a_${choice}`,
        caseId: choice,
        proposalId,
        rule: "late_parcel",
        question: "Go ahead?",
        found: [],
        wouldDo: "",
      });
      await tx.insert(decisions).values({
        workspaceId,
        askId: `a_${choice}`,
        choice,
        userId: "u1",
        ...(choice === "decline"
          ? { reason: "No." }
          : { proposalId, proposalHash: choice }),
      });
    }
    const detail = await answerDetail(tx, id, now);
    expect(detail?.uses.map((u) => u.caseId)).toEqual(["decline"]);
    expect((await listAnswers(tx, now))[0].uses).toBe(1);
    expect(await usedOn(tx, "approve")).toEqual([]);
    expect(await usedOn(tx, "change")).toEqual([]);
  });
});

test("an edited answer leads to the version at the end, and keeps its own uses", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    const first = await seedAnswer(tx, lateYes, now);
    await use(tx, first, "case1", "done");
    const second = await edit(tx, first);
    const third = await edit(tx, second);
    const uses = async (id: string) => {
      const found = await answerDetail(tx, id, now);
      return [found?.stops, found?.replacedBy, found?.uses.length];
    };
    expect(await uses(first)).toEqual([["retired"], third, 1]);
    expect(await uses(second)).toEqual([["retired"], third, 0]);
    expect(await uses(third)).toEqual([[], null, 0]);
    expect((await usedOn(tx, "case1")).map((u) => u.answer.id)).toEqual([
      first,
    ]);
  });
});

test("answers say every reason they do not apply to the newest policy, and which that is, and stay inside their workspace", async () => {
  const ws = await bareWorkspace();
  const id = await withWorkspace(ws, async (tx) => {
    const id = await seedAnswer(tx, lateYes, now);
    await use(tx, id, "case1", "done");
    const said = async () => {
      const [listed] = await listAnswers(tx, now);
      const detail = await answerDetail(tx, id, now);
      expect(detail?.stops).toEqual(listed.stops);
      expect(detail?.newestPolicy).toBe(listed.newestPolicy);
      return [listed.newestPolicy, ...listed.stops];
    };
    expect(await said()).toEqual([1]);
    await savePolicy(tx, 2, {});
    expect(await said()).toEqual([2, "policy_changed"]);
    await tx
      .update(answers)
      .set({ reviewOn: now, wrongAt: now, wrongCase: "case1" });
    expect(await said()).toEqual([2, "wrong", "policy_changed", "review_due"]);
    return id;
  });
  await withWorkspace(await bareWorkspace(), async (tx) => {
    expect(await listAnswers(tx, now)).toEqual([]);
    expect(await answerDetail(tx, id, now)).toBeNull();
    expect(await usedOn(tx, "case1")).toEqual([]);
  });
});

test("only an answer about a late parcel says that the policy now has other days", async () => {
  const ws = await bareWorkspace();
  await withWorkspace(ws, async (tx) => {
    const late = await seedAnswer(tx, lateYes, now);
    const final = await seedAnswer(
      tx,
      { ...lateYes, kind: "final_sale_damage" },
      now,
    );
    const stopped = await seedAnswer(tx, { ...lateYes, retiredAt: now }, now);
    const said = async () => {
      const found = await listAnswers(tx, now);
      for (const { id, otherDays } of found)
        expect((await answerDetail(tx, id, now))?.otherDays).toBe(otherDays);
      return new Map(found.map((a) => [a.id, a.otherDays]));
    };
    const none = new Map<string, string | null>(
      [late, final, stopped].map((id) => [id, null]),
    );
    // Another version with the same days changes nothing it says.
    await savePolicy(tx, 2, { returnDays: 60 });
    expect(await said()).toEqual(none);
    await savePolicy(tx, 3, { reportDays: 45 });
    expect(await said()).toEqual(
      new Map(none).set(
        late,
        "This answer is about 30 days, and your policy now says 45. For cases under the new policy, Shepley will ask again.",
      ),
    );
    // One given under those days is held to them, not to the built-in ones.
    await tx.update(answers).set({ policyVersion: 3 });
    expect(await said()).toEqual(none);
    await savePolicy(tx, 4, { reportDays: 1 });
    expect((await said()).get(late)).toBe(
      "This answer is about 45 days, and your policy now says 1. For cases under the new policy, Shepley will ask again.",
    );
  });
});
