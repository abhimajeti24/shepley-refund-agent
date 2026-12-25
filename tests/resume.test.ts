import { describe, expect, test } from "vitest";
import { readCase } from "@/agent/cases";
import { type ModelClient, runCase } from "@/agent/run";
import { type Choice, decide, openAsk, undoDecision } from "@/asks/asks";
import { runCrew } from "@/crew/run";
import { withWorkspace } from "@/db/client";
import { proposals } from "@/db/schema";
import { owner } from "./helpers/db";
import { calls, fails, message, scripted } from "./helpers/model";
import { now, shop } from "./helpers/shop";

const run = (ws: string, client: ModelClient) =>
  runCase({
    workspaceId: ws,
    caseId: "case1",
    now,
    client,
    model: "claude-opus-5-5",
    effort: "medium",
  });
const refundHat = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};

describe("a case picks up where it stopped", () => {
  test("a run cut after the second turn resumes at the third, sending the same history", async () => {
    const ws = await shop();
    const first = scripted(
      calls("list_orders"),
      calls("get_order", { orderNumber: 10001 }),
      fails(new Error("connection lost")),
    );
    await expect(run(ws, first)).rejects.toThrow("connection lost");
    const second = scripted(calls("propose", refundHat));
    const result = await run(ws, second);
    expect(second.requests).toHaveLength(1);
    expect(second.requests[0]).toEqual(first.requests[2]);
    expect(result).toMatchObject({
      state: "working",
      proposalId: expect.stringMatching(/^prop_/),
      turns: 3,
      toolCalls: 3,
    });
    const { events } = await withWorkspace(ws, (tx) => readCase(tx, "case1"));
    expect(events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5, 6, 7]);
  });

  test("a declined proposal continues the conversation with the reason", async () => {
    const ws = await shop();
    const first = scripted(calls("propose", refundHat));
    const { proposalId } = await run(ws, first);
    await withWorkspace(ws, async (tx) => {
      const ask = await openAsk(tx, {
        caseId: "case1",
        proposalId,
        rule: "over_limit",
        question: "Refund the hat?",
        found: [],
        wouldDo: "Refund $24.00",
      });
      const member = {
        userId: "u1",
        workspaceId: ws,
        role: "approver" as const,
      };
      expect(
        await decide(tx, member, ask.id, {
          choice: "decline",
          reason: "Store credit only, please.",
        }),
      ).toEqual({ ok: true });
    });
    const credit = {
      ...refundHat,
      action: "store_credit",
      lines: [],
      reply: "Here is store credit.",
    };
    const second = scripted(calls("propose", credit));
    expect(await run(ws, second)).toMatchObject({ state: "working" });
    const sent = second.requests[0].messages;
    // Everything the first run sent and got, then the person's answer to the proposal.
    expect(sent.slice(0, 2)).toMatchObject([
      first.requests[0].messages[0],
      { role: "assistant" },
    ]);
    const proposed = (sent[1].content as { type: string; id: string }[]).find(
      (b) => b.type === "tool_use",
    );
    expect(sent.slice(2)).toEqual([
      {
        role: "user",
        content: [
          {
            type: "tool_result",
            tool_use_id: proposed?.id,
            content: expect.stringMatching(/Store credit only, please\./),
          },
        ],
      },
    ]);
  });

  test.each([
    "the single agent",
    "the crew",
  ])("%s never sees the facts kept with an approval: the same bytes with and without them", async (who) => {
    const crew = who === "the crew";
    const play = (ws: string, client: ModelClient) =>
      crew
        ? runCrew({ workspaceId: ws, caseId: "case1", now, client })
        : run(ws, client);
    const says = (value: unknown) =>
      message([{ type: "text", text: JSON.stringify(value) }], "end_turn");
    const first = scripted(
      ...(crew
        ? [
            says({
              intent: "damaged_or_wrong",
              orderNumbers: [10001],
              claims: ["The hat arrived torn."],
              requestedOutcome: "refund",
              steering: { flagged: false, passage: null },
            }),
            calls("draft", { goal: "Refund it.", open: null, answers: [] }),
            says(refundHat),
            says({ agree: true, problem: null }),
          ]
        : [calls("propose", refundHat)]),
    );
    const ws = await shop();
    const { proposalId } = await play(ws, first);
    // Approved, undone, asked again, then sent back.
    const member = { userId: "u1", workspaceId: ws, role: "approver" } as const;
    const answered = (choice: (hash: string) => Choice) =>
      withWorkspace(ws, async (tx) => {
        const [p] = await tx.select().from(proposals);
        const { id } = await openAsk(tx, {
          caseId: "case1",
          proposalId,
          rule: "over_limit",
          question: "Refund the hat?",
          found: [],
          wouldDo: "",
        });
        expect(await decide(tx, member, id, choice(p.hash))).toEqual({
          ok: true,
        });
        return id;
      });
    const yes = await answered((proposalHash) => ({
      choice: "approve",
      proposalHash,
    }));
    await withWorkspace(ws, (tx) => undoDecision(tx, member, yes));
    await answered(() => ({ choice: "decline", reason: "Store credit only." }));
    const kept = await owner.query(
      "select data from case_events where workspace_id = $1 and data ? 'facts'",
      [ws],
    );
    expect(kept.rows).toHaveLength(1);

    const sent = async () => {
      const client = scripted(fails(new Error("connection lost")));
      await expect(play(ws, client)).rejects.toThrow("connection lost");
      return JSON.stringify(client.requests);
    };
    const withFacts = await sent();
    await owner.query(
      "update case_events set data = data - 'facts' where workspace_id = $1",
      [ws],
    );
    expect(await sent()).toBe(withFacts);
    expect(withFacts).toContain("Store credit only.");
    expect(withFacts).not.toContain("storeCreditCents");
  });
});
