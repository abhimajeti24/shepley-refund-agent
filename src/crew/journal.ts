import {
  addEvent,
  type CaseDetail,
  type EventKind,
  readCase,
} from "@/agent/cases";
import type { ModelId } from "@/agent/cost";
import type { GaveUp } from "@/agent/run";
import { type Tx, withWorkspace } from "@/db/client";
import type { Compared } from "./noted";

/**
 * A person's no, and what changed on the order of the draft that they said it
 * to. Two fields, so that neither can pass for the other. In a sample shop, and
 * in a record from before it was kept, there is no second one.
 */
export type Heard = { content: string; compared?: Compared | null };
/** Compares the order of this draft, or of none. Undefined in a sample shop. */
export type SinceAsked = (
  proposalId: string | null,
) => Promise<Compared | null | undefined>;

export type Journal = {
  /**
   * The next recorded model_turn or tool_result in seq order, or run it and
   * record it. Throws SentBack when a person said no at this point.
   */
  next<T>(
    kind: "model_turn" | "tool_result",
    run: () => Promise<{ data: T; costMicros?: number }>,
  ): Promise<T>;
  /** In `tx` when given, so the outcome commits together with what it says. */
  record(kind: "outcome", data: unknown, tx?: Tx): Promise<void>;
  /**
   * What the calls handed out so far cost, recorded ones included. A rerun
   * adds them up in the order the first run did, so it stops where that one
   * stopped.
   */
  spentMicros(): number;
  /**
   * What a person said if they sent the case back right after the last call
   * handed out, whether the run had ended there or broke, with what changed on
   * the order of the draft that the run had ended with. Recorded once, as a
   * tool_result, and handed back on a rerun.
   */
  heard(): Promise<Heard | null>;
  /**
   * The latest outcome, when no call and no decline came after it: the run is
   * already over. A person's approval or undo does not reopen it.
   */
  finished(): {
    state: "working" | "waiting";
    gaveUp: GaveUp | null;
    proposalId: string | null;
  } | null;
  /**
   * Set by a run with caps. callRole calls it before every model call, replayed
   * or not, and it throws to stop the run.
   */
  beforeCall?(model: ModelId, promptTokens: number): void;
};

/**
 * The record holds another kind of event where the code asks for this one:
 * the code changed while the case was open.
 */
export class RecordMismatch extends Error {}

/** A person sent the case back here, so the round is over and their answer comes next. */
export class SentBack extends Error {
  constructor(readonly answer: Heard) {
    super(answer.content);
  }
}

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
  sinceAsked?: SinceAsked,
): Promise<Journal> {
  const { events } = await withWorkspace(workspaceId, (tx) =>
    readCase(tx, caseId),
  );
  const recorded = events.filter(isCall);
  let spent = 0;
  // The last call handed out, recorded or new.
  let handed = 0;
  // Numbered here, as in runCase: if two runs record at once, the primary key
  // refuses the second.
  let seq = events.at(-1)?.seq ?? 0;
  const add = async (
    kind: EventKind,
    data: unknown,
    costMicros = 0,
    tx?: Tx,
  ) => {
    const event = { seq: ++seq, kind, data, costMicros };
    if (tx) await addEvent(tx, caseId, event);
    else await withWorkspace(workspaceId, (tx) => addEvent(tx, caseId, event));
    events.push(event);
    return event;
  };
  const hand = <T>(event: Event) => {
    handed = event.seq;
    spent += event.costMicros;
    return event.data as T;
  };
  const latestOutcome = () => events.findLastIndex((e) => e.kind === "outcome");
  const take: Journal["next"] = async <T>(
    kind: "model_turn" | "tool_result",
    run: () => Promise<{ data: T; costMicros?: number }>,
  ) => {
    const event = recorded.shift();
    if (event) {
      if (event.kind !== kind)
        throw new RecordMismatch(
          `Event ${event.seq} is a ${event.kind}, where the code asks for a ${kind}`,
        );
      return hand<T>(event);
    }
    const { data, costMicros } = await run();
    // Exactly what a replay would hand back.
    return hand<T>(
      await add(kind, JSON.parse(JSON.stringify(data)), costMicros),
    );
  };
  const heard = async () => {
    const after = events.filter((e) => e.seq > handed);
    const call = after.findIndex(isCall);
    const since = call < 0 ? after : after.slice(0, call);
    const reasons = since
      .filter(isDecline)
      .map((e) => (e.data as Decision).reason);
    if (!reasons.length) return null;
    return take<Heard>("tool_result", async () => {
      // Of a draft from before the last call, the crew has heard it already.
      const ended = since.findLast((e) => e.kind === "outcome");
      const draft = (ended?.data as Outcome | undefined)?.proposalId ?? null;
      return {
        data: {
          role: "supervisor",
          name: "person",
          content: `A person at the shop answered instead: ${reasons.join("\n")}`,
          compared: await sinceAsked?.(draft),
        },
      };
    });
  };

  return {
    async next(kind, run) {
      const answer = await heard();
      if (answer !== null) throw new SentBack(answer);
      return take(kind, run);
    },
    heard,
    async record(kind, data, tx) {
      await add(kind, data, 0, tx);
    },
    spentMicros: () => spent,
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
