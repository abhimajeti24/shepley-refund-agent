import {
  addEvent,
  type CaseDetail,
  type EventKind,
  readCase,
} from "@/agent/cases";
import type { GaveUp } from "@/agent/run";
import { withWorkspace } from "@/db/client";

export type Journal = {
  /** The next recorded model_turn or tool_result in seq order, or run it and record it. */
  next<T>(
    kind: "model_turn" | "tool_result",
    run: () => Promise<{ data: T; costMicros?: number }>,
  ): Promise<T>;
  record(kind: "outcome", data: unknown): Promise<void>;
  /** Every model call's cost on this case, recorded ones included. */
  spentMicros(): number;
  /** Decline reasons recorded after the latest outcome, if the run is being sent back to work. */
  declinedWith(): string | null;
  /**
   * The latest outcome, when no call and no decline came after it: the run is
   * already over. A person's approval or undo does not reopen it.
   */
  finished(): {
    state: "working" | "waiting";
    gaveUp: GaveUp | null;
    proposalId: string | null;
  } | null;
};

/**
 * The record holds another kind of event where the code asks for this one:
 * the code changed while the case was open.
 */
export class RecordMismatch extends Error {}

type Event = CaseDetail["events"][number];
type Outcome = {
  state: "working" | "waiting";
  gaveUp: GaveUp | null;
  proposalId?: string | null;
};
type Decision = { choice: string; reason: string | null };

const isCall = (e: Event) =>
  e.kind === "model_turn" || e.kind === "tool_result";
const isDecline = (e: Event) =>
  e.kind === "decision" && (e.data as Decision).choice === "decline";

/**
 * Reads a case's history once. A run asks for its calls in the order it makes
 * them, and gets the recorded ones back instead of making them again, so a
 * crash costs at most the call in flight.
 */
export async function openJournal(
  workspaceId: string,
  caseId: string,
): Promise<Journal> {
  const { events } = await withWorkspace(workspaceId, (tx) =>
    readCase(tx, caseId),
  );
  const recorded = events.filter(isCall);
  let spent = events.reduce((sum, e) => sum + e.costMicros, 0);
  // Numbered here, as in runCase: if two runs record at once, the primary key
  // refuses the second.
  let seq = events.at(-1)?.seq ?? 0;
  const add = async (kind: EventKind, data: unknown, costMicros = 0) => {
    const event = { seq: ++seq, kind, data, costMicros };
    await withWorkspace(workspaceId, (tx) => addEvent(tx, caseId, event));
    events.push(event);
    spent += costMicros;
  };
  const latestOutcome = () => events.findLastIndex((e) => e.kind === "outcome");

  return {
    async next<T>(
      kind: "model_turn" | "tool_result",
      run: () => Promise<{ data: T; costMicros?: number }>,
    ) {
      const event = recorded.shift();
      if (event) {
        if (event.kind !== kind)
          throw new RecordMismatch(
            `Event ${event.seq} is a ${event.kind}, where the code asks for a ${kind}`,
          );
        return event.data as T;
      }
      const { data, costMicros } = await run();
      // Exactly what a replay would hand back.
      const saved: T = JSON.parse(JSON.stringify(data));
      await add(kind, saved, costMicros);
      return saved;
    },
    record: (kind, data) => add(kind, data),
    spentMicros: () => spent,
    declinedWith() {
      const decline = events.slice(latestOutcome() + 1).findLast(isDecline);
      return decline ? (decline.data as Decision).reason : null;
    },
    finished() {
      const at = latestOutcome();
      if (at < 0) return null;
      const after = events.slice(at + 1);
      if (after.some((e) => isCall(e) || isDecline(e))) return null;
      const outcome = events[at].data as Outcome;
      return {
        state: outcome.state,
        gaveUp: outcome.gaveUp,
        proposalId: outcome.proposalId ?? null,
      };
    },
  };
}
