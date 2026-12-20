import type { Ask } from "@/agent/tools";
import type { Proposal } from "@/shop/actions";
import type { EvalCase } from "../../evals/fixture";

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
