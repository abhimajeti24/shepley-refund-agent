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
import { answerDetail, listAnswers, usedOn } from "@/memory/queries";
import { builtIn } from "@/shop/policy";
import { seedAnswer } from "../evals/fixture";
import { lateYes } from "./helpers/answers";
import { bareWorkspace } from "./helpers/db";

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
    expect(listed).toMatchObject({ id, standing: "active", uses: 2 });
    expect(await usedOn(tx, "done")).toMatchObject([
      { answer: { id }, at: expect.any(Date) },
    ]);
    expect(await usedOn(tx, "in_doubt")).toHaveLength(1);
    for (const caseId of ["none", "pending", "refused", "undone"])
      expect(await usedOn(tx, caseId)).toEqual([]);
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
      return [found?.standing, found?.replacedBy, found?.uses.length];
    };
    expect(await uses(first)).toEqual(["retired", third, 1]);
    expect(await uses(second)).toEqual(["retired", third, 0]);
    expect(await uses(third)).toEqual(["active", null, 0]);
    expect((await usedOn(tx, "case1")).map((u) => u.answer.id)).toEqual([
      first,
    ]);
  });
});

test("answers say why they do not apply, and stay inside their workspace", async () => {
  const ws = await bareWorkspace();
  const id = await withWorkspace(ws, async (tx) => {
    const id = await seedAnswer(tx, lateYes, now);
    await use(tx, id, "case1", "done");
    await tx.update(answers).set({ policyVersion: builtIn.policyVersion + 1 });
    expect((await answerDetail(tx, id, now))?.standing).toBe("policy_changed");
    expect((await listAnswers(tx, now))[0].standing).toBe("policy_changed");
    return id;
  });
  await withWorkspace(await bareWorkspace(), async (tx) => {
    expect(await listAnswers(tx, now)).toEqual([]);
    expect(await answerDetail(tx, id, now)).toBeNull();
    expect(await usedOn(tx, "case1")).toEqual([]);
  });
});
