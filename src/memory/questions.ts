import type { IntakeForm } from "@/crew/forms";

export const kinds = [
  "late_parcel",
  "final_sale_damage",
  "policy_silent",
  "policy_conflict",
  "person_decides",
] as const;
export type Kind = (typeof kinds)[number];

/** What a condition is checked against. A null is a fact nobody has. */
export type QuestionFacts = {
  daysSinceOrder: number | null;
  daysSinceDelivery: number | null;
  /** Delivered minus due; 0 or less is on time; null until delivered. */
  daysLate: number | null;
  /** Any line in question is final sale. */
  finalSale: boolean;
  /** Of the lines in question, each once. */
  categories: string[];
  orderStatus: string | null;
  intent: IntakeForm["intent"] | null;
};

/** known is false when the crew reports a kind that code can check and code does not find it. */
export type OpenQuestion = {
  kind: Kind;
  what: string;
  facts: QuestionFacts;
  known: boolean;
};
