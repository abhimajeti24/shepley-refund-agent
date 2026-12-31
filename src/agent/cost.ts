import type Anthropic from "@anthropic-ai/sdk";

// Billionths of a dollar per token, so that every sum is a whole number.
// From the public price list, per million tokens: Opus 5.5 is $4 in, $20 out,
// $5 to write the cache for five minutes and $0.20 to read it.
const prices = {
  "claude-opus-5-5": { in: 4000, out: 20_000, write: 5000, read: 200 },
  "claude-sonnet-5-5": { in: 2000, out: 10_000, write: 2500, read: 100 },
  "claude-haiku-5-5": { in: 100, out: 500, write: 125, read: 10 },
};
export type ModelId = keyof typeof prices;

/**
 * The most that calls to a model may cost in a month, in millionths of a dollar:
 * for one shop, and for all of them together. `pnpm spend` reads them here too.
 */
export const limitsMicros = { shop: 10_000_000, site: 50_000_000 };

/** Above this many prompt tokens Haiku costs more than the price above. */
export const HAIKU_PROMPT = 100_000;

/**
 * The most a turn can cost, in millionths of a dollar: every prompt token at
 * the dearest input price, and an answer as long as it is allowed to be.
 */
export function worstTurnMicros(
  model: ModelId,
  promptTokens: number,
  outputTokens: number,
): number {
  const price = prices[model];
  if (!price) throw new Error(`No price for model ${model}`);
  return Math.ceil(
    (promptTokens * Math.max(price.in, price.write) +
      outputTokens * price.out) /
      1000,
  );
}

/** What one model turn cost, in millionths of a dollar, rounded up. */
export function costMicros(model: ModelId, usage: Anthropic.Usage): number {
  const price = prices[model];
  if (!price) throw new Error(`No price for model ${model}`);
  if (
    !Number.isInteger(usage?.input_tokens) ||
    !Number.isInteger(usage.output_tokens)
  )
    throw new Error("The model's answer came without usage");
  const write = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  if (
    model === "claude-haiku-5-5" &&
    usage.input_tokens + write + read > HAIKU_PROMPT
  )
    throw new Error("No price for a Haiku prompt over 100,000 tokens");
  return Math.ceil(
    (usage.input_tokens * price.in +
      usage.output_tokens * price.out +
      write * price.write +
      read * price.read) /
      1000,
  );
}
