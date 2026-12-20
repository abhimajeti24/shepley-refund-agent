import type Anthropic from "@anthropic-ai/sdk";
import { expect, test } from "vitest";
import { costMicros, type ModelId } from "@/agent/cost";

const usage = (t: {
  in?: number;
  out?: number;
  write?: number;
  read?: number;
}) =>
  ({
    input_tokens: t.in ?? 0,
    output_tokens: t.out ?? 0,
    cache_creation_input_tokens: t.write ?? 0,
    cache_read_input_tokens: t.read ?? 0,
  }) as Anthropic.Usage;

test("adds up all four kinds of token", () => {
  const all = { in: 1000, out: 500, write: 2000, read: 4000 };
  expect(costMicros("claude-opus-5-5", usage(all))).toBe(24800);
  expect(costMicros("claude-sonnet-5-5", usage(all))).toBe(12400);
  expect(costMicros("claude-haiku-5-5", usage(all))).toBe(640);
});

test("rounds up, and only when there is something to round", () => {
  expect(costMicros("claude-haiku-5-5", usage({ read: 1 }))).toBe(1);
  expect(costMicros("claude-opus-5-5", usage({ read: 15 }))).toBe(3);
  expect(costMicros("claude-opus-5-5", usage({}))).toBe(0);
});

test("no cache figures means no cache was used", () =>
  expect(
    costMicros("claude-opus-5-5", {
      input_tokens: 10,
      output_tokens: 1,
      cache_creation_input_tokens: null,
      cache_read_input_tokens: null,
    } as Anthropic.Usage),
  ).toBe(60));

test("never guesses a price", () => {
  expect(() => costMicros("claude-nope" as ModelId, usage({}))).toThrow(
    /price/,
  );
  expect(() =>
    costMicros("claude-opus-5-5", undefined as unknown as Anthropic.Usage),
  ).toThrow(/usage/);
  expect(() =>
    costMicros("claude-opus-5-5", {} as unknown as Anthropic.Usage),
  ).toThrow(/usage/);
});

test("a long Haiku prompt costs more than the listed price, so it is refused", () => {
  const prompt = { in: 50_000, write: 25_000, read: 25_000 };
  expect(costMicros("claude-haiku-5-5", usage(prompt))).toBeGreaterThan(0);
  expect(() =>
    costMicros("claude-haiku-5-5", usage({ ...prompt, in: 50_001 })),
  ).toThrow(/100,000/);
});
