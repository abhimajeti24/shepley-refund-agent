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
