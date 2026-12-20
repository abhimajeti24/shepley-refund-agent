import type Anthropic from "@anthropic-ai/sdk";
import { and, eq } from "drizzle-orm";
import { type Tx, withWorkspace } from "@/db/client";
import { cases } from "@/db/schema";
import { addEvent, type EventKind, readCase } from "./cases";
import { costMicros, type ModelId, worstTurnMicros } from "./cost";
import { agentVersion, firstMessage, systemPrompt } from "./prompt";
import { runTool, tools } from "./tools";

/** The one call the loop makes, so a test can stand in for the API. */
export type ModelClient = {
  messages: {
    create(
      body: Anthropic.MessageCreateParamsNonStreaming,
      options?: { signal?: AbortSignal },
    ): Promise<Anthropic.Message>;
  };
};
export type GaveUp =
  | "turn_cap"
  | "tool_cap"
  | "cost_cap"
  | "looped"
  | "cut_off"
  | "refused"
  | "no_decision";
export type Effort = "low" | "medium" | "high";
export type RunResult = {
  /** Working when it proposed something, waiting when a person has it. */
  state: "working" | "waiting";
  gaveUp: GaveUp | null;
  /** What it proposed, for the gate and the executor. */
  proposalId: string | null;
  turns: number;
  toolCalls: number;
  refusedProposals: number;
  costMicros: number;
  agentVersion: string;
};

const MAX_TURNS = 12;
const MAX_TOOL_CALLS = 25;
const MAX_COST_MICROS = 600_000;
const MAX_MS = 180_000;
const MAX_TOKENS = 8000;
const REMINDER = "Finish with propose or ask_person.";
const CACHE = { type: "ephemeral" } as const;

/** Reasons to stop that make the answer unusable, even if it holds a tool call. */
const unusable: Partial<Record<Anthropic.StopReason, GaveUp>> = {
  max_tokens: "cut_off",
  model_context_window_exceeded: "cut_off",
  refusal: "refused",
};

/**
 * Works one case until it proposes something or a person has it. Carrying the
 * proposal out is the executor's job.
 * Throws when something broke, such as the API or the connection. The case then
 * stays "working" and cannot be run again, because its history has begun.
 */
export async function runCase(opts: {
  workspaceId: string;
  caseId: string;
  now: Date;
  client: ModelClient;
  model: ModelId;
  effort: Effort;
  signal?: AbortSignal;
}): Promise<RunResult> {
  const { workspaceId, caseId, now, client, model, effort } = opts;
  const limit = AbortSignal.timeout(MAX_MS);
  const signal = opts.signal ? AbortSignal.any([opts.signal, limit]) : limit;

  // Every read and write is its own short transaction, so no connection is
  // held while the model thinks.
  const ticket = await withWorkspace(workspaceId, async (tx) => {
    const found = await readCase(tx, caseId);
    if (found.state !== "working" || found.events.length)
      throw new Error("This case already ran");
    await tx.update(cases).set({ agentVersion }).where(eq(cases.id, caseId));
    return found;
  });

  // Events are numbered here, not in the database. If two runs start at once,
  // both want number 1, the primary key refuses the second, and that run ends.
  let seq = 0;
  const record = (tx: Tx, kind: EventKind, data: unknown, cost = 0) =>
    addEvent(tx, caseId, { seq: ++seq, kind, data, costMicros: cost });

  const result = {
    turns: 0,
    toolCalls: 0,
    refusedProposals: 0,
    costMicros: 0,
    agentVersion,
  };
  const found: string[] = [];
  const giveUp = async (gaveUp: GaveUp): Promise<RunResult> => {
    await withWorkspace(workspaceId, async (tx) => {
      await tx
        .update(cases)
        .set({
          state: "waiting",
          ask: {
            reason: gaveUp,
            question: "I couldn't finish this one. What should happen?",
            found,
            wouldDo: "",
          },
        })
        .where(and(eq(cases.id, caseId), eq(cases.state, "working")));
      await record(tx, "outcome", { state: "waiting", gaveUp });
    });
    return { state: "waiting", gaveUp, proposalId: null, ...result };
  };

  const messages: Anthropic.MessageParam[] = [
    { role: "user", content: firstMessage(ticket, now) },
  ];
  const asked = new Set<string>();
  let reminded = false;
  // An upper bound on the next prompt's size, so the cap is checked against
  // what the next turn could cost, not what was spent so far.
  // ponytail: one token per character bounds new text from above; the API's
  // token count replaces the guess after every turn.
  const chars = (value: unknown) => JSON.stringify(value).length;
  let promptTokens = chars({ systemPrompt, tools, messages });
  const say = (content: Anthropic.MessageParam["content"]) => {
    messages.push({ role: "user", content });
    promptTokens += chars(content);
  };

  while (true) {
    if (result.turns >= MAX_TURNS) return giveUp("turn_cap");
    const worst = worstTurnMicros(model, promptTokens, MAX_TOKENS);
    if (result.costMicros + worst > MAX_COST_MICROS) return giveUp("cost_cap");
    signal.throwIfAborted();

    const answer = await client.messages.create(
      {
        model,
        max_tokens: MAX_TOKENS,
        // One breakpoint after the prompt, shared by every case, and one that
        // moves along with the conversation.
        system: [{ type: "text", text: systemPrompt, cache_control: CACHE }],
        cache_control: CACHE,
        tools,
        tool_choice: { type: "auto", disable_parallel_tool_use: true },
        output_config: { effort },
        messages,
      },
      { signal },
    );
    const cost = costMicros(model, answer.usage);
    result.turns++;
    result.costMicros += cost;
    const { content, stop_reason: stopReason, usage } = answer;
    // The whole conversation so far, its thinking included, goes into the next prompt.
    promptTokens =
      usage.input_tokens +
      (usage.cache_creation_input_tokens ?? 0) +
      (usage.cache_read_input_tokens ?? 0) +
      usage.output_tokens;
    await withWorkspace(workspaceId, (tx) =>
      record(tx, "model_turn", { content, stopReason, usage }, cost),
    );
    if (answer.model !== model)
      throw new Error(`Asked ${model}, but ${answer.model} answered`);

    const stop = stopReason && unusable[stopReason];
    if (stop) return giveUp(stop);
    // Exactly as received: this model ties its thinking to the conversation.
    // An empty answer is left out, because the API refuses empty messages.
    if (content.length) messages.push({ role: "assistant", content });

    const calls = content.filter((block) => block.type === "tool_use");
    if (!calls.length) {
      if (reminded) return giveUp("no_decision");
      reminded = true;
      say(REMINDER);
      continue;
    }

    const answers: Anthropic.ToolResultBlockParam[] = [];
    for (const { id, name, input } of calls) {
      const call = `${name} ${JSON.stringify(input)}`;
      if (asked.has(call)) return giveUp("looped");
      asked.add(call);
      if (result.toolCalls >= MAX_TOOL_CALLS) return giveUp("tool_cap");
      signal.throwIfAborted();
      result.toolCalls++;

      // The proposal and its place in the history are saved together or not at all.
      const { tool, state } = await withWorkspace(workspaceId, async (tx) => {
        const tool = await runTool(tx, caseId, name, input, now);
        await record(tx, "tool_result", { id, name, ...tool });
        if (!tool.done) return { tool };
        // A proposal leaves the case working: it is not carried out yet.
        const state = tool.proposalId ? "working" : "waiting";
        const proposalId = tool.proposalId ?? null;
        await record(tx, "outcome", { state, gaveUp: null, proposalId });
        return { tool, state } as const;
      });
      if (state)
        return {
          state,
          gaveUp: null,
          proposalId: tool.proposalId ?? null,
          ...result,
        };

      if (name === "propose") result.refusedProposals++;
      found.push(`${call}: ${tool.content}`.slice(0, 500));
      answers.push({
        type: "tool_result",
        tool_use_id: id,
        content: tool.content,
        is_error: tool.isError,
      });
    }
    say(answers);
  }
}
