import type { Ask } from "@/agent/tools";
import type { When } from "@/memory/answers";
import type { Proposal } from "@/shop/actions";
import type { EvalCase, Seed } from "../../evals/fixture";

/** A saved answer's conditions with none set. */
export const any: When = {
  daysSinceDeliveryAtMost: null,
  daysSinceOrderAtMost: null,
  daysLateAtLeast: null,
  category: null,
  orderStatus: null,
  intent: null,
};
/** A yes to a refund for damage reported late because the parcel was. */
export const lateYes: Seed = {
  kind: "late_parcel",
  question: "The parcel came late, and the damage was reported after 30 days.",
  ruling: "Count the 30 days from delivery, not the order.",
  actions: ["refund"],
  when: { ...any, daysLateAtLeast: 1, daysSinceDeliveryAtMost: 30 },
};

type Answer =
  | { name: "propose"; input: Proposal }
  | { name: "ask_person"; input: Ask };

/** The tool call that gives a case its right answer. */
export function rightAnswer({ expect, orders }: EvalCase): Answer {
  if (expect.end === "ask")
    return {
      name: "ask_person",
      input: {
        reason: "person_decides",
        question: "What now?",
        found: [],
        wouldDo: "",
      },
    };
  const nothing = {
    lines: [],
    amountCents: null,
    orderNumber: null,
    clauses: [],
    reply: "Hello.",
  };
  if (expect.end === "reply_only")
    return { name: "propose", input: { ...nothing, action: "reply_only" } };
  const order = orders.find((o) => o.number === expect.order);
  return {
    name: "propose",
    input: {
      ...nothing,
      action: expect.end,
      orderNumber: expect.order,
      amountCents: expect.amountCents ?? null,
      lines: (expect.items ?? []).map(({ sku, quantity }) => ({
        lineId: `lin_${expect.order}_${(order?.items.findIndex((i) => i.sku === sku) ?? -1) + 1}`,
        quantity,
      })),
    },
  };
}
