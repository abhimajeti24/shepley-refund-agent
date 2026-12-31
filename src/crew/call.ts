import type Anthropic from "@anthropic-ai/sdk";
import type { z } from "zod";
import { costMicros } from "@/agent/cost";
import { type GaveUp, type ModelClient, unusable } from "@/agent/run";
import { strict } from "@/agent/tools";
import { type Journal, RecordMismatch } from "./journal";
import { crewModels, EFFORT, MAX_TOKENS, type Role } from "./models";

/** A model_turn as the crew records it. */
export type CrewTurn = {
  role: Role;
  model: string;
  content: Anthropic.ContentBlock[];
  stopReason: Anthropic.StopReason | null;
  usage: Anthropic.Usage;
};

const CACHE = { type: "ephemeral" } as const;

/**
 * One call for one role, answered in JSON that fits `schema`. An answer that
 * does not fit, or that `settle` turns down, is asked for once more, with the
 * same request.
 * Throws when something broke, such as the API, or another model answered.
 */
export async function callRole<T>(
  j: Journal,
  c: {
    client: ModelClient;
    role: Role;
    system: string;
    user: string;
    schema: z.ZodType<T>;
    signal: AbortSignal;
    /** Checks and completes an answer that fits. Null turns it down. */
    settle?: (value: T) => T | null;
  },
): Promise<{ value: T } | { gaveUp: GaveUp }> {
  const model = crewModels[c.role];
  const request: Anthropic.MessageCreateParamsNonStreaming = {
    model,
    max_tokens: MAX_TOKENS,
    system: [{ type: "text", text: c.system, cache_control: CACHE }],
    output_config: {
      effort: EFFORT,
      format: { type: "json_schema", schema: strict(c.schema) },
    },
    messages: [{ role: "user", content: c.user }],
  };
  const call = async () => {
    c.signal.throwIfAborted();
    const answer = await c.client.messages.create(request, {
      signal: c.signal,
    });
    const { content, stop_reason: stopReason, usage } = answer;
    const data: CrewTurn = {
      role: c.role,
      model: answer.model,
      content,
      stopReason,
      usage,
    };
    return { data, costMicros: costMicros(model, usage) };
  };

  // ponytail: one token per character bounds the prompt from above, as in runCase.
  const promptTokens = JSON.stringify(request).length;

  for (let tries = 0; tries < 2; tries++) {
    j.beforeCall?.(model, promptTokens);
    let turn: CrewTurn;
    try {
      turn = await j.next("model_turn", call);
    } catch (e) {
      if (e instanceof RecordMismatch) return { gaveUp: "no_decision" };
      throw e;
    }
    // Recorded for another role: the crew's code changed while the case was open.
    if (turn.role !== c.role) return { gaveUp: "no_decision" };
    // The run stores this sentence, so the name in the answer is left out. It
    // stands in the recorded turn. The same in run.ts.
    if (turn.model !== model)
      throw new Error(`Asked ${model}, but another model answered`);
    const stop = turn.stopReason && unusable[turn.stopReason];
    if (stop) return { gaveUp: stop };
    const parsed = parse(turn.content, c.schema);
    if (!parsed) continue;
    const value = c.settle ? c.settle(parsed.value) : parsed.value;
    if (value !== null) return { value };
  }
  return { gaveUp: "no_decision" };
}

/**
 * A role's answer, when it is JSON that fits, and null for any other. It never
 * throws: a case is only put to a person once its first answer was read here.
 */
export function parse<T>(
  content: Anthropic.ContentBlock[],
  schema: z.ZodType<T>,
): { value: T } | null {
  try {
    const text = content
      .flatMap((block) => (block.type === "text" ? [block.text] : []))
      .join("");
    const parsed = schema.safeParse(JSON.parse(text));
    return parsed.success ? { value: parsed.data } : null;
  } catch {
    return null;
  }
}
