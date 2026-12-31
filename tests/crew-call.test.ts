import { describe, expect, test } from "vitest";
import { z } from "zod";
import { addEvent, type EventKind, readCase } from "@/agent/cases";
import type { ModelClient } from "@/agent/run";
import { strict } from "@/agent/tools";
import { callRole } from "@/crew/call";
import { type Journal, openJournal, RecordMismatch } from "@/crew/journal";
import type { Role } from "@/crew/models";
import { withWorkspace } from "@/db/client";
import { message, scripted, type Turn } from "./helpers/model";
import { shop } from "./helpers/shop";

const Answer = z.object({
  verdict: z.enum(["yes", "no"]),
  why: z.string(),
});
const yes = { verdict: "yes", why: "It fits." };

const answers = (value: unknown): Turn =>
  message([{ type: "text", text: JSON.stringify(value) }], "end_turn");
const writes = (text: string): Turn =>
  message([{ type: "text", text }], "end_turn");

const ask = (
  j: Journal,
  client: ModelClient,
  role: Role = "policy",
  signal = new AbortController().signal,
) =>
  callRole(j, {
    client,
    role,
    system: "Say yes or no.",
    user: "Is it a yes?",
    schema: Answer,
    signal,
  });
const events = async (ws: string) =>
  (await withWorkspace(ws, (tx) => readCase(tx, "case1"))).events;
const add = (ws: string, seq: number, kind: EventKind, data: unknown) =>
  withWorkspace(ws, (tx) => addEvent(tx, "case1", { seq, kind, data }));

describe.concurrent("one call for one role", () => {
  test("a recorded call is not made again after a crash", async () => {
    const ws = await shop();
    const client = scripted(answers(yes));
    const first = await ask(await openJournal(ws, "case1"), client);
    // The process died after the answer was recorded, before it was used.
    const again = await openJournal(ws, "case1");
    const second = await ask(again, client);
    expect(client.requests).toHaveLength(1);
    expect(first).toEqual({ value: yes });
    expect(second).toEqual(first);
    expect(again.spentMicros()).toBe(150);
  });

  test("output that fails the schema is asked once more, then it gives up", async () => {
    const ws = await shop();
    const client = scripted(
      writes("Yes, I think so."),
      answers({ verdict: "maybe", why: "Unsure." }),
    );
    expect(await ask(await openJournal(ws, "case1"), client)).toEqual({
      gaveUp: "no_decision",
    });
    expect(client.requests).toHaveLength(2);
    expect(client.requests[1]).toEqual(client.requests[0]);
    // Both answers cost money, so both are on the record.
    expect((await events(ws)).map((e) => [e.kind, e.costMicros])).toEqual([
      ["model_turn", 150],
      ["model_turn", 150],
    ]);
  });

  test("output that fails once is asked once more, and the second answer is used", async () => {
    const ws = await shop();
    const client = scripted(writes("{not json"), answers(yes));
    expect(await ask(await openJournal(ws, "case1"), client)).toEqual({
      value: yes,
    });
    expect(client.requests).toHaveLength(2);
  });

  test("a refusal gives up at once", async () => {
    const ws = await shop();
    const client = scripted(
      message([{ type: "text", text: "" }], "refusal"),
      answers(yes),
    );
    expect(await ask(await openJournal(ws, "case1"), client)).toEqual({
      gaveUp: "refused",
    });
    expect(client.requests).toHaveLength(1);
  });

  test("an answer cut off gives up at once", async () => {
    const ws = await shop();
    const client = scripted(
      message([{ type: "text", text: '{"verdict": "ye' }], "max_tokens"),
      answers(yes),
    );
    expect(await ask(await openJournal(ws, "case1"), client)).toEqual({
      gaveUp: "cut_off",
    });
    expect(client.requests).toHaveLength(1);
  });

  test("every call records its role and cost", async () => {
    const ws = await shop();
    const client = scripted(answers(yes), answers(yes));
    const j = await openJournal(ws, "case1");
    await ask(j, client, "intake");
    await ask(j, client, "checker");
    expect(client.requests.map((r) => r.model)).toEqual([
      "claude-haiku-5-5",
      "claude-sonnet-5-5",
    ]);
    const content = [{ type: "text", text: JSON.stringify(yes) }];
    const usage = { input_tokens: 1000, output_tokens: 100 };
    expect(await events(ws)).toEqual([
      {
        seq: 1,
        kind: "model_turn",
        data: {
          role: "intake",
          model: "claude-haiku-5-5",
          content,
          stopReason: "end_turn",
          usage,
        },
        costMicros: 150,
      },
      {
        seq: 2,
        kind: "model_turn",
        data: {
          role: "checker",
          model: "claude-sonnet-5-5",
          content,
          stopReason: "end_turn",
          usage,
        },
        costMicros: 3000,
      },
    ]);
    expect(j.spentMicros()).toBe(3150);
  });

  test("the request carries the schema and effort medium, and no thinking, sampling or tool_choice", async () => {
    const ws = await shop();
    const signals: (AbortSignal | undefined)[] = [];
    const client = scripted((body, options) => {
      signals.push(options.signal);
      return answers(yes)(body, options);
    });
    const signal = new AbortController().signal;
    await ask(await openJournal(ws, "case1"), client, "records", signal);
    const [request] = client.requests;
    expect(request).toEqual({
      model: "claude-haiku-5-5",
      max_tokens: 8000,
      system: [
        {
          type: "text",
          text: "Say yes or no.",
          cache_control: { type: "ephemeral" },
        },
      ],
      output_config: {
        effort: "medium",
        format: { type: "json_schema", schema: strict(Answer) },
      },
      messages: [{ role: "user", content: "Is it a yes?" }],
    });
    for (const key of [
      "thinking",
      "temperature",
      "top_p",
      "top_k",
      "tool_choice",
      "tools",
    ])
      expect(request).not.toHaveProperty(key);
    expect(signals).toEqual([signal]);
  });

  test("a recorded event of another kind than the code asks for gives up with no_decision, and makes no call", async () => {
    const ws = await shop();
    await add(ws, 1, "tool_result", { id: "toolu_1", content: "[]" });
    const client = scripted(answers(yes));
    expect(await ask(await openJournal(ws, "case1"), client)).toEqual({
      gaveUp: "no_decision",
    });
    expect(client.requests).toHaveLength(0);
  });

  test("a call recorded for another role gives up with no_decision, and makes no call", async () => {
    const ws = await shop();
    await add(ws, 1, "model_turn", {
      role: "intake",
      model: "claude-haiku-5-5",
      content: [{ type: "text", text: JSON.stringify(yes) }],
      stopReason: "end_turn",
      usage: { input_tokens: 1000, output_tokens: 100 },
    });
    const client = scripted(answers(yes));
    expect(await ask(await openJournal(ws, "case1"), client)).toEqual({
      gaveUp: "no_decision",
    });
    expect(client.requests).toHaveLength(0);
  });

  test("another model answering throws, after its answer is recorded", async () => {
    const ws = await shop();
    const client = scripted(
      message([{ type: "text", text: JSON.stringify(yes) }], "end_turn", {
        model: "claude-opus-5-5",
      }),
    );
    await expect(ask(await openJournal(ws, "case1"), client)).rejects.toThrow(
      "Asked claude-haiku-5-5, but claude-opus-5-5 answered",
    );
    expect((await events(ws)).map((e) => e.kind)).toEqual(["model_turn"]);
  });
});

describe.concurrent("the journal", () => {
  const turn = { role: "intake", content: [] };
  const result = { id: "toolu_1", content: "[]" };
  const never = async (): Promise<never> => {
    throw new Error("A recorded event ran again");
  };

  test("hands out recorded calls in order, past outcomes, decisions and undos, then records new ones after them", async () => {
    const ws = await shop();
    await add(ws, 1, "model_turn", turn);
    await add(ws, 2, "outcome", {
      state: "waiting",
      gaveUp: null,
      proposalId: "prop_1",
    });
    await add(ws, 3, "decision", { choice: "approve", reason: null });
    await add(ws, 4, "undo", { askId: "ask_1" });
    await add(ws, 5, "decision", {
      choice: "decline",
      reason: "Store credit only.",
    });
    await add(ws, 6, "tool_result", result);
    const j = await openJournal(ws, "case1");
    expect(j.finished()).toBeNull();
    expect(await j.next("model_turn", never)).toEqual(turn);
    expect(await j.heard()).toEqual(result);
    const fresh = { role: "intake", content: [{ type: "text", text: "{}" }] };
    expect(
      await j.next("model_turn", async () => ({ data: fresh, costMicros: 7 })),
    ).toEqual(fresh);
    expect(j.spentMicros()).toBe(7);
    expect((await events(ws)).at(-1)).toEqual({
      seq: 7,
      kind: "model_turn",
      data: fresh,
      costMicros: 7,
    });
  });

  test("a recorded event of another kind than the code asks for throws RecordMismatch, and runs nothing", async () => {
    const ws = await shop();
    await add(ws, 1, "tool_result", result);
    const j = await openJournal(ws, "case1");
    await expect(j.next("model_turn", never)).rejects.toBeInstanceOf(
      RecordMismatch,
    );
  });

  test("a run that ended is finished, and stays finished after a person approves", async () => {
    const ws = await shop();
    await add(ws, 1, "model_turn", turn);
    await add(ws, 2, "outcome", { state: "waiting", gaveUp: "cut_off" });
    const j = await openJournal(ws, "case1");
    const ended = { state: "waiting", gaveUp: "cut_off", proposalId: null };
    expect(j.finished()).toEqual(ended);
    expect(await j.next("model_turn", never)).toEqual(turn);
    expect(await j.heard()).toBeNull();
    await add(ws, 3, "decision", { choice: "approve", reason: null });
    expect((await openJournal(ws, "case1")).finished()).toEqual(ended);
  });

  test("a person's no with no outcome before it ends the round at the next call, and is recorded once", async () => {
    const ws = await shop();
    await add(ws, 1, "model_turn", turn);
    await add(ws, 2, "decision", { choice: "decline", reason: "No refund." });
    const content = "A person at the shop answered instead: No refund.";
    for (const _ of ["recorded now", "handed back"]) {
      const j = await openJournal(ws, "case1");
      expect(await j.next("model_turn", never)).toEqual(turn);
      await expect(j.next("model_turn", never)).rejects.toMatchObject({
        answer: { content },
      });
      expect(await j.heard()).toBeNull();
    }
    expect((await events(ws)).slice(2)).toEqual([
      {
        seq: 3,
        kind: "tool_result",
        data: { role: "supervisor", name: "person", content },
        costMicros: 0,
      },
    ]);
  });

  test("what changed is asked for the draft that the person said no to, or for none, and once", async () => {
    const ws = await shop();
    const no = { choice: "decline", reason: "No refund." };
    const ended = (proposalId: string | null) => ({
      state: "waiting",
      gaveUp: null,
      proposalId,
    });
    await add(ws, 1, "model_turn", turn);
    await add(ws, 2, "outcome", ended("prop_1"));
    await add(ws, 3, "decision", no);
    const asked: (string | null)[] = [];
    const compared = { orderNumber: 1007, lines: ["It was refunded."] };
    const open = async () => {
      const j = await openJournal(ws, "case1", async (id) => {
        asked.push(id);
        return id ? compared : null;
      });
      await j.next("model_turn", never);
      return j;
    };
    for (const _ of ["recorded now", "handed back"]) {
      expect(await (await open()).heard()).toMatchObject({ compared });
      expect(asked).toEqual(["prop_1"]);
    }
    // The round after it broke, or ended without a draft.
    await add(ws, 5, "decision", no);
    let j = await open();
    await j.heard();
    expect(await j.heard()).toMatchObject({ compared: null });
    await add(ws, 7, "outcome", ended(null));
    await add(ws, 8, "decision", no);
    j = await open();
    await j.heard();
    await j.heard();
    expect(await j.heard()).toMatchObject({ compared: null });
    expect(asked).toEqual(["prop_1", null, null]);
  });

  test("an outcome recorded now finishes the run", async () => {
    const ws = await shop();
    const j = await openJournal(ws, "case1");
    expect(j.finished()).toBeNull();
    await j.record("outcome", {
      state: "working",
      gaveUp: null,
      proposalId: "prop_1",
    });
    expect(j.finished()).toEqual({
      state: "working",
      gaveUp: null,
      proposalId: "prop_1",
    });
    expect((await events(ws)).map((e) => [e.seq, e.kind])).toEqual([
      [1, "outcome"],
    ]);
  });

  test("two runs at once cannot both record the next call", async () => {
    const ws = await shop();
    const [a, b] = [
      await openJournal(ws, "case1"),
      await openJournal(ws, "case1"),
    ];
    await a.next("model_turn", async () => ({ data: turn }));
    await expect(
      b.next("model_turn", async () => ({ data: turn })),
    ).rejects.toThrow();
    expect(await events(ws)).toHaveLength(1);
  });
});
