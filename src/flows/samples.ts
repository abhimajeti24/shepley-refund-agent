import type Anthropic from "@anthropic-ai/sdk";
import type { Ticket } from "@/agent/cases";
import type { Placed, Scene } from "@/shop/scenario";

export type SampleName = "asks" | "acts";
type Sample = {
  scene: Scene;
  ticket: (p: Placed) => Ticket;
  proposal: (p: Placed) => object;
};

/**
 * Two cases anyone can start, before any key or credits: the agent's turns are
 * written out here and played back, so they cost nothing.
 */
export const samples: Record<SampleName, Sample> = {
  // Day 34, with the courier 9 days late: the policy is silent, so it asks.
  asks: {
    scene: {
      customer: "Priya N.",
      product: { name: "Beck 2 tent", category: "tents", priceCents: 8400 },
      orderedDaysAgo: 34,
      dueAfter: 10,
      deliveredAfter: 19,
    },
    ticket: (p) => ({
      fromEmail: p.email,
      subject: "Tent arrived torn",
      message:
        "Hi, my tent finally came, more than a week late, and when I set it up at the weekend there was a long rip along the side seam. Can I have my money back? Priya",
    }),
    proposal: (p) => ({
      action: "refund",
      orderNumber: p.orderNumber,
      lines: [{ lineId: p.lineId, quantity: 1 }],
      amountCents: 8400,
      clauses: ["4.1"],
      reply:
        "Hi Priya, sorry about the tent. I've refunded the $84.00 to your card ending 4242. It should show in 3 to 5 working days.",
    }),
  },
  // Damaged and reported in days, well inside the limits: it acts.
  acts: {
    scene: {
      customer: "Sam K.",
      product: {
        name: "Pack rain cover",
        category: "packs",
        priceCents: 1800,
      },
      orderedDaysAgo: 6,
      dueAfter: 4,
      deliveredAfter: 3,
    },
    ticket: (p) => ({
      fromEmail: p.email,
      subject: "Rain cover has a hole",
      message:
        "The rain cover I ordered came with a hole near the drawcord. Could I get a refund? Thanks, Sam",
    }),
    proposal: (p) => ({
      action: "refund",
      orderNumber: p.orderNumber,
      lines: [{ lineId: p.lineId, quantity: 1 }],
      amountCents: 1800,
      clauses: ["4.1"],
      reply:
        "Hi Sam, sorry the rain cover arrived damaged. I've refunded the $18.00 to your card ending 4242.",
    }),
  },
};

/** The agent's turns for a sample: look up the order, then propose. */
export function sampleTurns(which: SampleName, p: Placed) {
  const calls: [string, unknown][] = [
    ["list_orders", {}],
    ["get_order", { orderNumber: p.orderNumber }],
    ["propose", samples[which].proposal(p)],
  ];
  return calls.map(
    ([name, input], i) =>
      ({
        id: `msg_sample_${i + 1}`,
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [
          { type: "tool_use", id: `toolu_sample_${i + 1}`, name, input },
        ],
        stop_reason: "tool_use",
        stop_sequence: null,
        usage: { input_tokens: 0, output_tokens: 0 },
      }) as unknown as Anthropic.Message,
  );
}
