import type Anthropic from "@anthropic-ai/sdk";
import { waitForHook, waitForSleep } from "@workflow/vitest";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { getRun, type Run, resumeHook, start } from "workflow/api";
import { getWorld } from "workflow/runtime";
import type { Choice } from "@/asks/asks";
import { withWorkspace } from "@/db/client";
import {
  asks,
  cases,
  executions,
  limits,
  proposals,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { caseFlow } from "@/flows/case";
import { answerAsk, stopAll } from "@/flows/start";
import { shop } from "../helpers/shop";

let ids = 0;
/** One recorded answer from the model, as the flow's model gives it. */
const turn = (name: string, input: unknown) =>
  ({
    id: `msg_${++ids}`,
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "tool_use", id: `toolu_${++ids}`, name, input }],
    stop_reason: "tool_use",
    stop_sequence: null,
    usage: { input_tokens: 1000, output_tokens: 100 },
  }) as unknown as Anthropic.Message;

const refundHat = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const creditInstead = {
  ...refundHat,
  action: "store_credit",
  lines: [],
  reply: "Here is store credit instead.",
};

/** The sample shop's case1, answered from a recording. */
async function replayed(
  turns: Anthropic.Message[],
  {
    flaky = false,
    refundLimit,
  }: { flaky?: boolean; refundLimit?: number } = {},
) {
  const ws = await shop();
  await withWorkspace(ws, async (tx) => {
    await tx
      .update(cases)
      .set({ replay: { turns, flaky } })
      .where(eq(cases.id, "case1"));
    if (refundLimit)
      await tx.insert(limits).values({
        workspaceId: ws,
        version: 1,
        values: { refund: { maxCents: refundLimit, alwaysAsk: false } },
        author: "test",
      });
  });
  return ws;
}
const begin = (ws: string) => start(caseFlow, [ws, "case1"]);

/** Lets the five seconds for undo pass at once. */
async function letItGo(run: Run<unknown>) {
  const sleep = await waitForSleep(run);
  await getRun(run.runId).wakeUp({ correlationIds: [sleep] });
}
/** The ask the run now waits on. */
async function asked(run: Run<unknown>): Promise<string> {
  const hook = await waitForHook(run);
  expect(hook.token).toMatch(/^ask:/);
  return hook.token.slice("ask:".length);
}
const answer = (ws: string, askId: string, c: Choice, userId = "u1") =>
  answerAsk({ userId, workspaceId: ws, role: "approver" }, askId, c);

const look = (ws: string) =>
  withWorkspace(ws, async (tx) => {
    const [found] = await tx
      .select({ state: cases.state, reply: cases.reply })
      .from(cases);
    const [order] = await tx
      .select({ refunded: shopOrders.refundedCents })
      .from(shopOrders)
      .where(eq(shopOrders.id, "o1"));
    return {
      ...found,
      refunded: order.refunded,
      asks: await tx.select().from(asks).orderBy(asks.createdAt),
      actions: await tx.select({ kind: shopActions.kind }).from(shopActions),
      executions: await tx.select({ state: executions.state }).from(executions),
    };
  });

describe.concurrent("a case as a durable run", () => {
  test("stopped: an approved refund waits, then goes out on resume", async () => {
    const ws = await replayed([turn("propose", refundHat)]);
    const admin = { userId: "a1", workspaceId: ws, role: "admin" } as const;
    await stopAll(admin, true);
    const run = await begin(ws);
    await letItGo(run);
    const [p] = await withWorkspace(ws, (tx) =>
      tx.select({ id: proposals.id }).from(proposals),
    );
    await waitForHook(run, { token: `resume:${p.id}` });
    expect(await look(ws)).toMatchObject({
      state: "working",
      refunded: 0,
      asks: [],
      actions: [],
      executions: [],
    });
    await stopAll(admin, false);
    expect(await run.returnValue).toBe("closed");
    expect(await look(ws)).toMatchObject({
      refunded: 2400,
      actions: [{ kind: "refund" }],
    });
  });

  test("inside the rules: acts without asking", async () => {
    const ws = await replayed([turn("propose", refundHat)]);
    const run = await begin(ws);
    await letItGo(run);
    expect(await run.returnValue).toBe("closed");
    expect(await look(ws)).toMatchObject({
      state: "closed",
      reply: refundHat.reply,
      refunded: 2400,
      asks: [],
      actions: [{ kind: "refund" }],
    });
  });

  test("over the limit: waits for a person, then acts once", async () => {
    const ws = await replayed([turn("propose", refundHat)], {
      refundLimit: 1000,
    });
    const run = await begin(ws);
    const askId = await asked(run);
    expect(await look(ws)).toMatchObject({
      state: "waiting",
      asks: [{ id: askId, rule: "over_limit" }],
      actions: [],
    });
    const [p] = (await look(ws)).asks;
    expect(
      await answer(ws, askId, {
        choice: "approve",
        proposalHash: await hashOf(ws, p.proposalId),
      }),
    ).toEqual({ ok: true });
    await letItGo(run);
    expect(await run.returnValue).toBe("closed");
    expect(await look(ws)).toMatchObject({
      refunded: 2400,
      actions: [{ kind: "refund" }],
      executions: [{ state: "done" }],
    });
  });

  test("decline: the agent tries again", async () => {
    const ws = await replayed(
      [turn("propose", refundHat), turn("propose", creditInstead)],
      { refundLimit: 1000 },
    );
    const run = await begin(ws);
    const askId = await asked(run);
    expect(
      await answer(ws, askId, {
        choice: "decline",
        reason: "Store credit only, please.",
      }),
    ).toEqual({ ok: true });
    await letItGo(run);
    expect(await run.returnValue).toBe("closed");
    expect(await look(ws)).toMatchObject({
      reply: creditInstead.reply,
      refunded: 0,
      actions: [{ kind: "store_credit" }],
    });
  });

  test("take over: nothing is carried out", async () => {
    const ws = await replayed([turn("propose", refundHat)], {
      refundLimit: 1000,
    });
    const run = await begin(ws);
    const askId = await asked(run);
    expect(await answer(ws, askId, { choice: "take_over" })).toEqual({
      ok: true,
    });
    expect(await run.returnValue).toBe("taken_over");
    expect(await look(ws)).toMatchObject({
      state: "taken_over",
      actions: [],
      executions: [],
    });
  });

  test("undo within five seconds: nothing is carried out", async () => {
    const ws = await replayed([turn("propose", refundHat)]);
    const run = await begin(ws);
    const undo = await waitForHook(run);
    expect(undo.token).toMatch(/^undo:prop_/);
    await resumeHook(undo.token, {});
    const askId = await asked(run);
    expect(await look(ws)).toMatchObject({
      state: "waiting",
      asks: [{ id: askId, rule: "undone" }],
      actions: [],
      executions: [],
    });
  });

  test("left for 24 hours, then approved: it acts", async () => {
    const ws = await replayed([turn("propose", refundHat)], {
      refundLimit: 1000,
    });
    const run = await begin(ws);
    const askId = await asked(run);
    // Nothing is timed while a person decides: the ask waits as long as it takes.
    await expect(waitForSleep(run, { timeout: 1500 })).rejects.toThrow();
    const [p] = (await look(ws)).asks;
    await answer(ws, askId, {
      choice: "approve",
      proposalHash: await hashOf(ws, p.proposalId),
    });
    await letItGo(run);
    expect(await run.returnValue).toBe("closed");
  });

  test("the order changed while it waited: asks again", async () => {
    const ws = await replayed([turn("propose", refundHat)], {
      refundLimit: 1000,
    });
    const run = await begin(ws);
    const askId = await asked(run);
    const [p] = (await look(ws)).asks;
    await withWorkspace(ws, (tx) =>
      tx
        .update(shopOrders)
        .set({ refundedCents: 500 })
        .where(eq(shopOrders.id, "o1")),
    );
    expect(
      await answer(ws, askId, {
        choice: "approve",
        proposalHash: await hashOf(ws, p.proposalId),
      }),
    ).toMatchObject({ ok: false, why: "facts_changed" });
    const again = await asked(run);
    expect(again).not.toBe(askId);
    const after = await look(ws);
    expect(after.asks).toHaveLength(2);
    expect(after.asks[1]).toMatchObject({
      id: again,
      proposalId: p.proposalId,
      facts: { refundedCents: 500 },
    });
    expect(after).toMatchObject({ state: "waiting", executions: [] });
  });

  test("approved twice: carried out once", async () => {
    const ws = await replayed([turn("propose", refundHat)], {
      refundLimit: 1000,
    });
    const run = await begin(ws);
    const askId = await asked(run);
    const [p] = (await look(ws)).asks;
    const proposalHash = await hashOf(ws, p.proposalId);
    const results = await Promise.all(
      ["u1", "u2"].map((u) =>
        answer(ws, askId, { choice: "approve", proposalHash }, u),
      ),
    );
    expect(results).toContainEqual({ ok: true });
    expect(results).toContainEqual(
      expect.objectContaining({ ok: false, why: "answered" }),
    );
    await letItGo(run);
    expect(await run.returnValue).toBe("closed");
    expect(await look(ws)).toMatchObject({
      refunded: 2400,
      actions: [{ kind: "refund" }],
      executions: [{ state: "done" }],
    });
  });

  test("a step that fails once is retried and refunds once", async () => {
    const ws = await replayed([turn("propose", refundHat)], { flaky: true });
    const run = await begin(ws);
    await letItGo(run);
    expect(await run.returnValue).toBe("closed");
    const world = await getWorld();
    const { data: steps } = await world.steps.list({
      runId: run.runId,
      resolveData: "none",
    });
    const carried = steps.filter((st) => st.stepName.endsWith("//executeStep"));
    expect(carried.map((st) => st.attempt)).toEqual([2]);
    expect(await look(ws)).toMatchObject({
      refunded: 2400,
      actions: [{ kind: "refund" }],
      executions: [{ state: "done" }],
    });
  });

  test("the model fails every time: a person gets the case", async () => {
    const ws = await replayed([]);
    const run = await begin(ws);
    const askId = await asked(run);
    expect(await look(ws)).toMatchObject({
      state: "waiting",
      asks: [
        {
          id: askId,
          rule: "broken",
          question: expect.stringMatching(/couldn't finish/),
        },
      ],
    });
  });

  test("with no recording and no model key, a person gets the case", async () => {
    const ws = await shop();
    const run = await begin(ws);
    const askId = await asked(run);
    expect((await look(ws)).asks).toMatchObject([
      { id: askId, rule: "model_unavailable" },
    ]);
  });
});

async function hashOf(ws: string, proposalId: string | null) {
  const [p] = await withWorkspace(ws, (tx) =>
    tx
      .select({ hash: proposals.hash })
      .from(proposals)
      .where(eq(proposals.id, proposalId ?? "")),
  );
  return p.hash;
}
