import type { WorkerResult } from "./forms";

export type Note = {
  role?: string;
  name: string;
  content: string;
  isError?: boolean;
};

/** The name of the recorded list of saved answers that Policy was shown. */
export const SAVED_ANSWERS = "saved_answers";

/** A tool result as lines a person can read, for the question they are asked. */
export function noted({ role, name, content, isError }: Note): string[] {
  // Records' own reads of the orders: its findings cover them. The check of a
  // draft names a function, and a draft it refused has its own row. The saved
  // answers Policy was shown are not what it found.
  if (role === "records" || name === "checkProposal" || name === SAVED_ANSWERS)
    return [];
  let lines = [`${name}: ${content}`];
  // The crew's Records and Policy answer in JSON: show what they found.
  if (
    role === "supervisor" &&
    !isError &&
    (name === "records" || name === "policy")
  ) {
    const { findings, unknowns } = JSON.parse(content) as WorkerResult;
    lines = [
      ...findings.map((f) => `${name}: ${f.claim}`),
      ...unknowns.map((u) => `${name} could not settle: ${u.what}`),
    ];
    if (!lines.length) lines = [`${name}: found nothing`];
  }
  return lines.map((line) => line.slice(0, 500));
}
