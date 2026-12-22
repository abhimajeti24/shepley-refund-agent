import { z } from "zod";
import { kinds } from "@/memory/questions";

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
    "compensation",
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
    .describe(
      'An order number, a line id, a policy clause like 4.1, or a saved answer like "answer:ans_1a2b3c4d".',
    ),
  quote: z
    .string()
    .nullable()
    .describe(
      "Word for word from the source, when it is policy text or a saved answer's ruling.",
    ),
});
export type Finding = z.infer<typeof Finding>;

export const Unknown = z.object({
  what: z.string(),
  blocking: z.boolean(),
  kind: z.enum(["fact", ...kinds]),
});
export type Unknown = z.infer<typeof Unknown>;

export const WorkerResult = z.object({
  status: z.enum(["done", "blocked"]),
  findings: z.array(Finding),
  unknowns: z.array(Unknown),
});
export type WorkerResult = z.infer<typeof WorkerResult>;

/** What the Supervisor hands to a person without a draft. */
export const CrewAsk = z.object({
  reason: z.enum(["missing_fact", "more_than_one_action", "stuck"]),
  question: z
    .string()
    .describe("One question the person can answer without opening the order."),
  found: z.array(z.string()).describe("The facts that matter, one per entry."),
  wouldDo: z.string().describe("What you would do if it were up to you."),
});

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
