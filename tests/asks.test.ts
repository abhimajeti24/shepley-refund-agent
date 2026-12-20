import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import { asks, decisions, executions, proposals } from "@/db/schema";
import { shop } from "./helpers/shop";

/** Drizzle wraps database errors, so the Postgres message sits on `cause`. */
const reason = async (run: Promise<unknown>) =>
  run.then(
    () => "nothing was refused",
    (e) => String(e.cause?.message ?? e.message),
  );

/** The sample shop's case1 with one proposal, one ask about it and one execution. */
const asked = async () => {
  const ws = await shop();
  await withWorkspace(ws, async (tx) => {
    await tx.insert(proposals).values({
      workspaceId: ws,
      id: "p1",
      caseId: "case1",
      action: "refund",
      orderNumber: 10001,
      lines: [{ lineId: "o1-hat", quantity: 1 }],
      amountCents: 2400,
      clauses: ["4.1"],
      reply: "Refunded.",
      hash: "h1",
      author: "agent",
    });
    await tx.insert(asks).values({
      workspaceId: ws,
      id: "ask1",
      caseId: "case1",
      proposalId: "p1",
      rule: "over_limit",
      question: "Refund $24.00?",
      found: [],
      wouldDo: "Refund $24.00",
    });
    await tx.insert(executions).values({
      workspaceId: ws,
      id: "x1",
      proposalId: "p1",
      state: "pending",
    });
  });
  return ws;
};
const decision = (ws: string, userId: string) => ({
  workspaceId: ws,
  askId: "ask1",
  choice: "approve" as const,
  proposalId: "p1",
  proposalHash: "h1",
  userId,
});

describe.concurrent("the tables keep their promises", () => {
  test("a second decision on one ask is refused", async () => {
    const ws = await asked();
    await withWorkspace(ws, (tx) =>
      tx.insert(decisions).values(decision(ws, "u1")),
    );
    const second = withWorkspace(ws, (tx) =>
      tx.insert(decisions).values(decision(ws, "u2")),
    );
    expect(await reason(second)).toMatch(/duplicate key.*decisions/);
  });

  test("the app cannot edit a proposal, an ask or a decision", async () => {
    const ws = await asked();
    await withWorkspace(ws, (tx) =>
      tx.insert(decisions).values(decision(ws, "u1")),
    );
    const refused = (run: Parameters<typeof withWorkspace>[1]) =>
      reason(withWorkspace(ws, run));
    expect(
      await Promise.all([
        refused((tx) => tx.update(proposals).set({ amountCents: 1 })),
        refused((tx) => tx.delete(proposals)),
        refused((tx) => tx.update(asks).set({ question: "?" })),
        refused((tx) => tx.update(decisions).set({ userId: "u2" })),
        refused((tx) => tx.delete(decisions)),
      ]),
    ).toEqual([
      "permission denied for table proposals",
      "permission denied for table proposals",
      "permission denied for table asks",
      "permission denied for table decisions",
      "permission denied for table decisions",
    ]);
  });

  test("the app can move an execution's state but not its proposal", async () => {
    const ws = await asked();
    await withWorkspace(ws, (tx) =>
      tx
        .update(executions)
        .set({ state: "done", providerRef: "r1", updatedAt: new Date() })
        .where(eq(executions.id, "x1")),
    );
    const moved = withWorkspace(ws, (tx) =>
      tx.update(executions).set({ proposalId: "p2" }),
    );
    expect(await reason(moved)).toBe("permission denied for table executions");
    const again = withWorkspace(ws, (tx) =>
      tx.insert(executions).values({
        workspaceId: ws,
        id: "x2",
        proposalId: "p1",
        state: "pending",
      }),
    );
    expect(await reason(again)).toMatch(/duplicate key.*executions_proposal/);
  });
});
