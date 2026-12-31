import type Anthropic from "@anthropic-ai/sdk";
import { crewModels, type Role } from "@/crew/models";
import type { Proposal } from "@/shop/actions";
import { toolUse } from "./model";

let ids = 0;
/** One recorded answer for one of the crew's roles. */
const answered = (
  role: Role,
  block: object,
  stopReason: Anthropic.StopReason = "end_turn",
) =>
  ({
    id: `msg_${++ids}`,
    type: "message",
    role: "assistant",
    model: crewModels[role],
    content: [block],
    stop_reason: stopReason,
    usage: { input_tokens: 1000, output_tokens: 100 },
  }) as unknown as Anthropic.Message;
const json = (role: Role, value: unknown) =>
  answered(role, { type: "text", text: JSON.stringify(value) });
/** On the order that `orderAtShopify` makes. */
export const reply: Proposal = {
  action: "reply_only",
  orderNumber: 1007,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "Which of the two hats is torn?",
};
/** The crew's turns for another draft, after a no. */
export const drafts = (proposal = reply) => [
  answered(
    "supervisor",
    toolUse("draft", { goal: "Ask which hat.", open: null, answers: [] }),
    "tool_use",
  ),
  json("resolver", proposal),
  json("checker", { agree: true, problem: null }),
];
/** The Supervisor has Records read these orders, and it reports nothing. */
export const looks = (orderNumbers: number[]) => [
  answered(
    "supervisor",
    toolUse("records", { goal: "What was in it?", orderNumbers }),
    "tool_use",
  ),
  json("records", { status: "done", findings: [], unknowns: [] }),
];
/** The crew's turns for one ticket, from Intake to an accepted draft. */
export const crew = (proposal = reply, orderNumbers = [1007]) => [
  json("intake", {
    intent: "damaged_or_wrong",
    orderNumbers,
    claims: ["A hat arrived torn."],
    requestedOutcome: "refund",
    steering: { flagged: false, passage: null },
  }),
  ...drafts(proposal),
];
