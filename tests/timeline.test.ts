import { expect, test } from "vitest";
import { crewRows } from "@/app/(app)/cases/[id]/crew";

test("Intake's claims read as the customer's words", () => {
  const form = {
    intent: "damaged_or_wrong",
    orderNumbers: [10001],
    claims: ["The hat arrived torn."],
    requestedOutcome: "refund",
    steering: { flagged: false, passage: null },
  };
  const row = crewRows()("model_turn", {
    role: "intake",
    content: [{ type: "text", text: JSON.stringify(form) }],
  });
  expect(row?.details).toEqual(["The customer says: The hat arrived torn."]);
});

const turn = (sourceId: string, quote: string | null) => ({
  role: "policy",
  content: [
    {
      type: "text",
      text: JSON.stringify({
        status: "done",
        findings: [{ claim: "It applies.", sourceId, quote }],
        unknowns: [],
      }),
    },
  ],
});
const ruling = "Count the 30 days from delivery.";
const handed = {
  role: "policy",
  name: "saved_answers",
  content: JSON.stringify([{ id: "ans_00000001", question: "Late?", ruling }]),
  isError: false,
};

test("a saved answer Policy used is named as one, and the list it was handed is no row", () => {
  const rows = crewRows();
  expect(rows("tool_result", handed)).toBeNull();
  expect(rows("model_turn", turn("answer:ans_00000001", ruling))).toEqual({
    text: "Policy found a saved answer",
    details: ["It applies."],
  });
});

test("an answer of Policy's that was turned down is not shown as something it found", () => {
  const rows = crewRows();
  rows("tool_result", handed);
  const turnedDown = {
    text: "Policy's answer didn't match its sources, so it wasn't used",
  };
  for (const [id, quote] of [
    ["4.1", "It must be reported within 60 days."],
    ["answer:ans_00000002", ruling],
  ])
    expect(rows("model_turn", turn(id, quote))).toEqual(turnedDown);
  expect(rows("model_turn", turn("4.2", null))?.text).toBe("Policy found 4.2");
});

test("what an earlier crew's Policy said was used unchecked, and still reads as found", () => {
  const row = crewRows()("model_turn", turn("4.1", "Refund it."));
  expect(row?.text).toBe("Policy found 4.1");
});
