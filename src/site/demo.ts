import type { Role } from "@/crew/models";
import json from "./demo.json";

// The front page's cases. tests/flows/demo.flow.test.ts writes demo.json by
// playing them through the crew, the gate and the executor. Types only from
// elsewhere: a page that reads this pulls in the data and nothing more.

/** A row of a case's story. `used`: a saved answer, its ruling in `quote`. */
export type ToldRow = {
  text: string;
  quote?: string;
  details?: string[];
  used?: true;
};
export type ToldAsk = {
  question: string;
  why: string[];
  found: string[];
  cited: string[];
  reply: string;
};
export type Told = {
  customer: string;
  subject: string;
  message: string;
  rows: ToldRow[];
  ask: ToldAsk | null;
  reply: string | null;
  costMicros: number;
};
export type Demo = {
  crewVersion: string;
  recordedOn: string;
  /** Maya, up to her question. */
  first: Told;
  /** What the approval adds. */
  approved: { rows: ToldRow[]; reply: string };
  /** The answer it offers to save, in the app's words. */
  offer: { question: string; ruling: string; does: string; when: string };
  declined: {
    recordedOn: string;
    reason: string;
    rows: ToldRow[];
    reply: string;
  };
  /** Tom, after the answer was saved and after it was not. */
  next: { saved: Told; unsaved: Told };
  /** Maya's case, by role. */
  roleMicros: Record<Role, number>;
};

export const demo = json as Demo;
