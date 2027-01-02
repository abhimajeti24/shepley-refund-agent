import type { cases } from "@/db/schema";
import { dollars } from "@/lib/format";

export type CaseState = (typeof cases.$inferSelect)["state"];

/** A case's state in words, with a colour beside the word, never instead of it. */
export const states: Record<CaseState, { word: string; dot: string }> = {
  working: { word: "Working", dot: "bg-carbon" },
  executing: { word: "Carrying out", dot: "bg-carbon" },
  waiting: { word: "Waiting", dot: "bg-on-fill" },
  in_doubt: { word: "In doubt", dot: "bg-red" },
  closed: { word: "Closed", dot: "bg-green" },
  taken_over: { word: "Taken over", dot: "bg-slate" },
};
export function StateWord({ state }: { state: CaseState }) {
  return (
    <span
      className={`inline-flex items-center gap-x-1.5 rounded-sm px-2 py-0.5 whitespace-nowrap ${
        // Filled only where it needs somebody.
        state === "waiting" ? "bg-canary text-on-fill" : "bg-rail text-ink"
      }`}
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ring-1 ring-ink/20 ring-inset ${states[state].dot}`}
      />
      {states[state].word}
    </span>
  );
}

/** Model cost from millionths of a dollar. Below a cent it keeps four places. */
export const cost = (micros: number) =>
  micros > 0 && micros < 10_000
    ? `$${(micros / 1e6).toFixed(4)}`
    : dollars(Math.round(micros / 1e4));
