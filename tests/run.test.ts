import { describe, expect, test, vi } from "vitest";
import { readCase } from "@/agent/cases";
import { agentVersion, systemPrompt } from "@/agent/prompt";
import { type ModelClient, type RunResult, runCase } from "@/agent/run";
import { tools } from "@/agent/tools";
import { withWorkspace } from "@/db/client";
import { execute } from "@/shop/executor";
import {
  calls,
  fails,
  message,
  says,
  scripted,
  stopsWith,
  toolUse,
} from "./helpers/model";
import { now, shop } from "./helpers/shop";

const read = (ws: string) => withWorkspace(ws, (tx) => readCase(tx, "case1"));
const ask = {
  reason: "policy_silent",
  question: "Change the address?",
  found: ["Still being packed"],
  wouldDo: "Change it",
};
const run = (ws: string, client: ModelClient, signal?: AbortSignal) =>
  runCase({
    workspaceId: ws,
    caseId: "case1",
    now,
    client,
    model: "claude-opus-5-5",
    effort: "medium",
    signal,
  });
const refundHat = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const refundHatDone = {
  kind: "refund",
  orderNumber: 10001,
  amountCents: 2400,
  items: [{ sku: "hat", quantity: 1 }],
};
const order = (orderNumber: number) => calls("get_order", { orderNumber });

describe.concurrent("the loop", () => {
  test("looks, proposes and stops", async () => {
    const ws = await shop();
    const model = scripted(
      calls("list_orders"),
      order(10001),
      calls("propose", refundHat),
    );
    const result = await run(ws, model);
    expect(result).toEqual({
      state: "working",
      gaveUp: null,
      proposalId: expect.any(String),
      turns: 3,
      toolCalls: 3,
      refusedProposals: 0,
      costMicros: 18000,
      agentVersion,
    });
    // Proposing carries nothing out; the executor does.
    expect(await read(ws)).toMatchObject({ state: "working", action: null });
    expect(await execute(ws, result.proposalId ?? "")).toBe("done");
    expect(await read(ws)).toMatchObject({
      state: "closed",
      reply: "Your refund is on its way.",
      action: { kind: "refund", amountCents: 2400 },
    });
  });

  test("every request asks for the same thing in the same way", async () => {
    const model = scripted(order(10001), calls("ask_person", ask));
    await run(await shop(), model);
    expect(model.requests).toHaveLength(2);
    for (const { messages, ...request } of model.requests)
      expect(request).toEqual({
        model: "claude-opus-5-5",
        max_tokens: 8000,
        system: [
          {
            type: "text",
            text: systemPrompt,
            cache_control: { type: "ephemeral" },
          },
        ],
        cache_control: { type: "ephemeral" },
        tools,
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        output_config: { effort: "medium" },
      });
  });

  test("history only ever grows", async () => {
    const model = scripted(
      calls("list_orders"),
      says("Let me think."),
      order(10002),
      order(10001),
      calls("ask_person", ask),
    );
    await run(await shop(), model);
    const histories = model.requests.map((r) => r.messages);
    expect(histories.map((h) => h.length)).toEqual([1, 3, 5, 7, 9]);
    for (let i = 1; i < histories.length; i++)
      expect(histories[i].slice(0, histories[i - 1].length)).toEqual(
        histories[i - 1],
      );
    // The model's own words go back untouched, thinking included.
    expect(histories[1][1]).toEqual({
      role: "assistant",
      content: [
        {
          type: "thinking",
          thinking: "",
          signature: expect.stringContaining("signature"),
        },
        {
          type: "tool_use",
          id: expect.any(String),
          name: "list_orders",
          input: {},
        },
      ],
    });
  });

  test("a tool's answer goes back under the call it belongs to", async () => {
    const model = scripted(order(10002), calls("ask_person", ask));
    await run(await shop(), model);
    const [, assistant, user] = model.requests[1].messages;
    const called = (assistant.content as { id?: string }[]).at(-1);
    expect(user).toEqual({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: called?.id,
          content: "No such order: 10002.",
          is_error: true,
        },
      ],
    });
  });

  test("every turn and tool call is stored with its cost", async () => {
    const ws = await shop();
    const result = await run(
      ws,
      scripted(order(10001), calls("propose", refundHat)),
    );
    const { events } = await read(ws);
    expect(events.map((e) => [e.seq, e.kind])).toEqual([
      [1, "model_turn"],
      [2, "tool_result"],
      [3, "model_turn"],
      [4, "tool_result"],
      [5, "outcome"],
    ]);
    expect(events.reduce((sum, e) => sum + e.costMicros, 0)).toBe(
      result.costMicros,
    );
    expect(events[2].data).toMatchObject({
      stopReason: "tool_use",
      usage: { input_tokens: 1000, output_tokens: 100 },
      content: [{}, { name: "propose", input: refundHat }],
    });
    expect(events[4].data).toEqual({
      state: "working",
      gaveUp: null,
      proposalId: result.proposalId,
    });
  });

  test("asking a person ends it", async () => {
    const ws = await shop();
    const result = await run(
      ws,
      scripted(order(10001), calls("ask_person", ask)),
    );
    expect(result).toMatchObject({ state: "waiting", gaveUp: null, turns: 2 });
    expect(await read(ws)).toMatchObject({
      state: "waiting",
      ask,
      action: null,
    });
  });

  test("a refused proposal goes back as an error, and it can do better", async () => {
    const ws = await shop();
    const model = scripted(
      calls("propose", { ...refundHat, amountCents: 99999 }),
      calls("propose", refundHat),
    );
    expect(await run(ws, model)).toMatchObject({
      state: "working",
      refusedProposals: 1,
    });
    expect(model.requests[1].messages[2].content).toMatchObject([
      { is_error: true, content: expect.stringMatching(/^Amount/) },
    ]);
  });

  test("text without a decision gets one reminder", async () => {
    const ws = await shop();
    const model = scripted(
      says("I think a refund."),
      calls("propose", refundHat),
    );
    expect(await run(ws, model)).toMatchObject({ state: "working", turns: 2 });
    expect(model.requests[1].messages[2]).toEqual({
      role: "user",
      content: "Finish with propose or ask_person.",
    });
  });

  test("an empty answer is not sent back, since the API refuses those", async () => {
    const model = scripted(message([], "end_turn"), calls("ask_person", ask));
    await run(await shop(), model);
    expect(model.requests[1].messages.map((m) => m.role)).toEqual([
      "user",
      "user",
    ]);
  });
});

type GivesUp = [
  why: RunResult["gaveUp"],
  turns: Parameters<typeof scripted>,
  expected: Partial<RunResult>,
];
const dear = { input_tokens: 0, output_tokens: 15_000 };
const givesUp: GivesUp[] = [
  ["looped", [order(10001), order(10001)], { turns: 2, toolCalls: 1 }],
  [
    "looped",
    [
      calls("propose", { ...refundHat, amountCents: 1e6 }),
      calls("propose", { ...refundHat, amountCents: 1e6 }),
    ],
    { refusedProposals: 1 },
  ],
  ["no_decision", [says("Hm."), says("Hm.")], { turns: 2, toolCalls: 0 }],
  ["no_decision", [says("Hm."), order(10001), says("Hm.")], { turns: 3 }],
  [
    "cut_off",
    [stopsWith("max_tokens", "propose", refundHat)],
    { toolCalls: 0 },
  ],
  [
    "cut_off",
    [stopsWith("model_context_window_exceeded", "propose", refundHat)],
    { toolCalls: 0 },
  ],
  ["refused", [stopsWith("refusal", "propose", refundHat)], { toolCalls: 0 }],
  [
    "turn_cap",
    Array.from({ length: 13 }, (_, i) => order(20000 + i)),
    { turns: 12, costMicros: 72000 },
  ],
  [
    "tool_cap",
    [
      message(
        Array.from({ length: 26 }, (_, i) =>
          toolUse("get_order", { orderNumber: 20000 + i }),
        ),
        "tool_use",
      ),
    ],
    { turns: 1, toolCalls: 25 },
  ],
  [
    "cost_cap",
    [1, 2, 3].map((n) =>
      message([toolUse("get_order", { orderNumber: n })], "tool_use", {
        usage: dear,
      }),
    ),
    { turns: 2, costMicros: 600_000 },
  ],
];

describe.concurrent("giving up hands the case to a person", () => {
  test.for(givesUp)("%s", async ([gaveUp, turns, expected]) => {
    const ws = await shop();
    const result = await run(ws, scripted(...turns));
    expect(result).toMatchObject({ state: "waiting", gaveUp, ...expected });
    const after = await read(ws);
    expect(after).toMatchObject({
      state: "waiting",
      action: null,
      reply: null,
      ask: { reason: gaveUp },
    });
    expect(after.events.at(-1)).toMatchObject({
      kind: "outcome",
      data: { state: "waiting", gaveUp },
    });
    expect(after.events.reduce((sum, e) => sum + e.costMicros, 0)).toBe(
      result.costMicros,
    );
  });

  test("before a turn that could take the case past its cap", async () => {
    // 100,000 prompt tokens is $0.40 a turn: a second one would end at $0.80.
    const big = { input_tokens: 100_000, output_tokens: 0 };
    const ws = await shop();
    const result = await run(
      ws,
      scripted(
        ...[1, 2, 3].map((n) =>
          message([toolUse("get_order", { orderNumber: n })], "tool_use", {
            usage: big,
          }),
        ),
      ),
    );
    expect(result).toMatchObject({ gaveUp: "cost_cap", turns: 1 });
    expect(result.costMicros).toBeLessThanOrEqual(600_000);
  });

  test("with what was found so far", async () => {
    const ws = await shop();
    await run(
      ws,
      scripted(
        order(10001),
        calls("propose", { ...refundHat, amountCents: 99999 }),
        stopsWith("refusal"),
      ),
    );
    const { found } = (await read(ws)).ask as { found: string[] };
    expect(found).toEqual([
      expect.stringMatching(/^get_order.*10001/),
      expect.stringMatching(/^propose.*Amount/),
    ]);
  });
});

describe.concurrent("a broken run is an error, not an answer", () => {
  const stillWorking = { state: "working", action: null, ask: null };

  test("the API fails halfway", async () => {
    const ws = await shop();
    const model = scripted(order(10001), fails(new Error("overloaded")));
    await expect(run(ws, model)).rejects.toThrow("overloaded");
    const after = await read(ws);
    expect(after).toMatchObject(stillWorking);
    // What the first turn cost is still on record.
    expect(after.events.map((e) => e.costMicros)).toEqual([6000, 0]);
  });

  test("a different model answered", async () => {
    const ws = await shop();
    const model = scripted(
      message([toolUse("propose", refundHat)], "tool_use", {
        model: "claude-haiku-5-5",
      }),
    );
    await expect(run(ws, model)).rejects.toThrow(
      "Asked claude-opus-5-5, but another model answered",
    );
    const after = await read(ws);
    expect(after).toMatchObject(stillWorking);
    expect(after.events).toHaveLength(1);
  });

  test("the caller stops it while the model is thinking", async () => {
    const ws = await shop();
    const stop = new AbortController();
    const model = scripted((_, { signal }) => {
      stop.abort(new Error("stopped"));
      signal?.throwIfAborted();
      throw new Error("the signal never arrived");
    });
    await expect(run(ws, model, stop.signal)).rejects.toThrow("stopped");
    expect(await read(ws)).toMatchObject(stillWorking);
  });

  test("stopped between turns, it asks the model nothing more", async () => {
    const ws = await shop();
    const stop = new AbortController();
    const model = scripted(
      (...args) => {
        stop.abort(new Error("stopped"));
        return order(10001)(...args);
      },
      calls("propose", refundHat),
    );
    await expect(run(ws, model, stop.signal)).rejects.toThrow("stopped");
    expect(model.requests).toHaveLength(1);
    expect(await read(ws)).toMatchObject(stillWorking);
  });

  test("a finished case gives its outcome again without asking the model", async () => {
    const ws = await shop();
    await run(ws, scripted(calls("ask_person", ask)));
    const before = await read(ws);
    const model = scripted(calls("propose", refundHat));
    expect(await run(ws, model)).toMatchObject({
      state: "waiting",
      gaveUp: null,
      proposalId: null,
    });
    expect(model.requests).toEqual([]);
    expect(await read(ws)).toEqual(before);
  });

  test("two runs at once leave one action at most", async () => {
    const ws = await shop();
    const results = await Promise.allSettled(
      [1, 2].map(() =>
        run(ws, scripted(order(10001), calls("propose", refundHat))),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([
      "fulfilled",
      "rejected",
    ]);
    const won = results.find((r) => r.status === "fulfilled");
    const { proposalId } = (won as PromiseFulfilledResult<RunResult>).value;
    expect(await execute(ws, proposalId ?? "")).toBe("done");
    const after = await read(ws);
    expect(after).toMatchObject({ state: "closed", action: refundHatDone });
    expect(after.events.map((e) => e.seq)).toEqual([1, 2, 3, 4, 5]);
  });
});

test("a run has 180 seconds", async () => {
  const ws = await shop();
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(AbortSignal.abort(new Error("out of time")));
  try {
    const model = scripted(calls("propose", refundHat));
    await expect(run(ws, model)).rejects.toThrow("out of time");
    expect(timeout).toHaveBeenCalledWith(180_000);
    expect(await read(ws)).toMatchObject({ state: "working", action: null });
  } finally {
    timeout.mockRestore();
  }
});

describe("who can start the agent", () => {
  test("only the durable run starts it, so the gate always comes after", () => {
    const files = import.meta.glob<string>("../src/**/*.{ts,tsx}", {
      query: "?raw",
      import: "default",
      eager: true,
    });
    const outside = Object.entries(files).filter(
      ([path]) =>
        !["../src/agent/", "../src/crew/", "../src/flows/"].some((inside) =>
          path.startsWith(inside),
        ),
    );
    expect(outside.length).toBeGreaterThan(40);
    expect(
      outside
        .filter(([, text]) => /agent\/(run|tools)|@anthropic-ai/.test(text))
        .map(([path]) => path),
    ).toEqual([]);
  });

  test("tests have no API key", () =>
    expect(process.env.ANTHROPIC_API_KEY).toBeUndefined());
});
