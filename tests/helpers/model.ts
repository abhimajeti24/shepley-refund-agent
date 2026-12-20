import type Anthropic from "@anthropic-ai/sdk";
import type { ModelClient } from "@/agent/run";

type Body = Anthropic.MessageCreateParamsNonStreaming;
type Options = { signal?: AbortSignal };
/** One answer from the model. */
export type Turn = (
  body: Body,
  options: Options,
) => Anthropic.Message | Promise<Anthropic.Message>;

let ids = 0;
/** 6,000 micros a turn on Opus 5.5. */
const USAGE = { input_tokens: 1000, output_tokens: 100 };

export const message =
  (
    content: unknown[],
    stopReason: Anthropic.StopReason,
    change: { model?: string; usage?: object } = {},
  ): Turn =>
  (body) =>
    ({
      id: `msg_${++ids}`,
      type: "message",
      role: "assistant",
      model: body.model,
      content,
      stop_reason: stopReason,
      usage: USAGE,
      ...change,
    }) as unknown as Anthropic.Message;

const thinking = () => ({
  type: "thinking",
  thinking: "",
  signature: `signature ${++ids}`,
});
export const toolUse = (name: string, input: unknown) => ({
  type: "tool_use",
  id: `toolu_${++ids}`,
  name,
  input,
});

export const calls = (name: string, input: unknown = {}): Turn =>
  message([thinking(), toolUse(name, input)], "tool_use");
export const says = (text: string): Turn =>
  message([thinking(), { type: "text", text }], "end_turn");
/** Stops early with half a tool call, which must not run. */
export const stopsWith = (
  reason: Anthropic.StopReason,
  name = "list_orders",
  input: unknown = {},
): Turn => message([toolUse(name, input)], reason);
export const fails = (error: Error): Turn => {
  return () => {
    throw error;
  };
};

/** A model that gives these answers in this order, and keeps every request it got. */
export function scripted(...turns: Turn[]): ModelClient & { requests: Body[] } {
  const requests: Body[] = [];
  const left = [...turns];
  return {
    requests,
    messages: {
      async create(body, options = {}) {
        requests.push(structuredClone(body));
        const turn = left.shift();
        if (!turn) throw new Error("The script has no more turns");
        return turn(body, options);
      },
    },
  };
}
