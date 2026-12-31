import Anthropic from "@anthropic-ai/sdk";
import { logError } from "@/lib/log";
import { book, type Full, settle } from "./allowance";
import {
  costMicros,
  HAIKU_PROMPT,
  type ModelId,
  worstTurnMicros,
} from "./cost";
import type { ModelClient } from "./run";

/** The next call to a model may not be made. Nothing was sent. */
export class NoAllowance extends Error {
  constructor(readonly why: Full) {
    super(`No allowance: ${why}`);
  }
}

const UNREACHED = ["ENOTFOUND", "EAI_AGAIN", "ECONNREFUSED"];

/**
 * Whether a request surely never left: the name was not found, or every address
 * refused the connection. The library wraps the error of `fetch`, which holds
 * the reason, or one for each address.
 */
function neverLeft(e: unknown): boolean {
  const { code, cause, errors } = Object(e);
  const inner = [cause, ...(Array.isArray(errors) ? errors : [])].filter(
    Boolean,
  );
  return (
    (UNREACHED.includes(code) || (!code && inner.length > 0)) &&
    inner.every(neverLeft)
  );
}

/** Whether a call that failed surely cost nothing. In doubt it did. */
function costsNothing(e: unknown): boolean {
  const { status, message } = Object(e);
  // It can be about an answer that was written, and nobody says that is free.
  if (status === 400 && /content filtering policy/i.test(message)) return false;
  // Turned away before a model saw it, or 529: overloaded.
  return (status >= 400 && status < 500) || status === 529 || neverLeft(e);
}

/**
 * Whether a call failed for a reason that can pass by itself: too many at once,
 * a fault at the provider, or a connection that was lost or took too long.
 */
export const mayPass = (e: unknown): boolean =>
  e instanceof Anthropic.APIConnectionError ||
  (e instanceof Anthropic.APIError && (e.status === 429 || e.status >= 500));

/**
 * What a run may store of a call that failed for good: a sentence of ours, with
 * the status. The library's own error holds what the provider said, and the one
 * about an answer that is no JSON quotes it. Both can hold a customer's words.
 * Null for every other error.
 */
export function inOurWords(e: unknown): Error | null {
  if (e instanceof Anthropic.APIError && e.status)
    return new Error(`The model could not be asked: ${e.status}`);
  if (e instanceof SyntaxError)
    return new Error("The model's answer could not be read");
  return null;
}

/**
 * What is a block in an answer. Everything behind this counts on a list of them,
 * and what is recorded is read again each time the case is put to a person. An
 * answer without any is asked for once more, and then a person has the case.
 */
const blocksOf = (content: unknown): Anthropic.ContentBlock[] =>
  Array.isArray(content)
    ? content.filter((block) => typeof block?.type === "string")
    : [];

/**
 * The same client, but the most a call can cost is booked for this workspace
 * before it is sent, and corrected when the answer comes. A crash in between, or
 * an error that does not say that nothing was done, leaves it booked.
 * Give it a client that does not repeat a call by itself: only the one is booked.
 */
export function metered(client: ModelClient, workspaceId: string): ModelClient {
  return {
    messages: {
      async create(body, options) {
        const model = body.model as ModelId;
        // No token is shorter than a byte. A letter can be more than one.
        const bytes = Buffer.byteLength(JSON.stringify(body));
        // Haiku costs five times as much for more than 100,000 tokens.
        const dearer =
          model === "claude-haiku-5-5" && bytes > HAIKU_PROMPT ? 5 : 1;
        const worst = dearer * worstTurnMicros(model, bytes, body.max_tokens);
        // Today's month, and not that of the case, which can be older.
        const booked = await book(workspaceId, worst, new Date());
        if (typeof booked === "string") throw new NoAllowance(booked);
        // Not settled, the larger number stays. The answer is paid for already.
        const cost = (micros: number) =>
          settle(workspaceId, booked.month, worst, micros).catch((e) =>
            logError("settle", e),
          );
        // The time ran out while it was booked.
        if (options?.signal?.aborted) {
          await cost(0);
          options.signal.throwIfAborted();
        }

        const answer = await client.messages
          .create(body, options)
          .catch(async (e) => {
            if (costsNothing(e)) await cost(0);
            throw e;
          });
        await cost(costMicros(model, answer.usage));
        return { ...answer, content: blocksOf(answer.content) };
      },
    },
  };
}
