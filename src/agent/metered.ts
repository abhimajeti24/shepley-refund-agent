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

        const answer = await client.messages
          .create(body, options)
          .catch(async (e) => {
            // Turned away before a model saw it, or 529: overloaded.
            const status = e?.status;
            if ((status >= 400 && status < 500) || status === 529)
              await cost(0);
            throw e;
          });
        if (answer.stop_reason !== "refusal")
          await cost(costMicros(model, answer.usage));
        return answer;
      },
    },
  };
}
