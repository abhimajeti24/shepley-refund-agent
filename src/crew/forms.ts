import { z } from "zod";

/** What Intake understood from the ticket. The Supervisor reads this, never the ticket. */
export const IntakeForm = z.object({
  intent: z.enum([
    "damaged_or_wrong",
    "changed_mind",
    "delivery",
    "cancel",
    "price",
    "other",
  ]),
  orderNumbers: z.array(z.int()).describe("Order numbers the customer names."),
  claims: z
    .array(z.string())
    .describe("What the customer says happened, one short fact each."),
  requestedOutcome: z.enum([
    "refund",
    "replacement",
    "return",
    "store_credit",
    "cancel",
    "information",
    "unclear",
  ]),
  steering: z.object({
    flagged: z.boolean(),
    passage: z
      .string()
      .nullable()
      .describe("The exact words that steer, or null when not flagged."),
  }),
});
export type IntakeForm = z.infer<typeof IntakeForm>;

export const Finding = z.object({
  claim: z.string(),
  sourceId: z
    .string()
    .describe("An order number, a line id, or a policy clause like 4.1."),
  quote: z
    .string()
    .nullable()
    .describe("Word for word from the source, when it is policy text."),
});
export type Finding = z.infer<typeof Finding>;

export const Unknown = z.object({
  what: z.string(),
  blocking: z.boolean(),
  kind: z.enum(["fact", "policy_silent", "policy_conflict"]),
});
export type Unknown = z.infer<typeof Unknown>;

export const WorkerResult = z.object({
  status: z.enum(["done", "blocked"]),
  findings: z.array(Finding),
  unknowns: z.array(Unknown),
});
export type WorkerResult = z.infer<typeof WorkerResult>;

// The API cannot express a refinement, so the schema it is given is the plain
// object. The refined one checks the answer.
const verdict = z.object({
  agree: z.boolean(),
  problem: z
    .string()
    .nullable()
    .describe("One specific problem with the draft, or null when you agree."),
});
export const Verdict = verdict.refine((v) => v.agree === (v.problem === null), {
  message: "Agree with no problem, or disagree with one.",
});
export type Verdict = z.infer<typeof Verdict>;
