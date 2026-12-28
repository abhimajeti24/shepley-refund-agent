import { expect, test } from "vitest";
import { crewRows, proposed } from "@/app/(app)/cases/[id]/crew";
import { builtIn, writePolicy } from "@/shop/policy";

test("Intake's claims read as the customer's words", () => {
  const form = {
    intent: "damaged_or_wrong",
    orderNumbers: [10001],
    claims: ["The hat arrived torn."],
    requestedOutcome: "refund",
    steering: { flagged: false, passage: null },
  };
  const row = crewRows(builtIn)("model_turn", {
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
  const rows = crewRows(builtIn);
  expect(rows("tool_result", handed)).toBeNull();
  expect(rows("model_turn", turn("answer:ans_00000001", ruling))).toEqual({
    text: "Policy found a saved answer",
    details: ["It applies."],
  });
});

test("an answer of Policy's that was turned down is not shown as something it found", () => {
  const rows = crewRows(builtIn);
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

test("Policy's answer is held to the policy the case runs under", () => {
  const clause = "Gift wrap is never refunded.";
  const own = { ...builtIn, policy: writePolicy(builtIn.days, [clause]) };
  const read = (book: typeof builtIn) => {
    const rows = crewRows(book);
    rows("tool_result", handed);
    return rows("model_turn", turn("8.1", clause))?.text;
  };
  expect(read(own)).toBe("Policy found 8.1");
  expect(read(builtIn)).toBe(
    "Policy's answer didn't match its sources, so it wasn't used",
  );
});

test("what an earlier crew's Policy said was used unchecked, and still reads as found", () => {
  const row = crewRows(builtIn)("model_turn", turn("4.1", "Refund it."));
  expect(row?.text).toBe("Policy found 4.1");
});

/** Policy's row for findings that rest on these sources. */
const found = (...sources: string[]) =>
  crewRows(builtIn)("model_turn", {
    role: "policy",
    content: [
      {
        type: "text",
        text: JSON.stringify({
          status: "done",
          findings: sources.map((sourceId) => ({
            claim: `About ${sourceId}.`,
            sourceId,
            quote: null,
          })),
          unknowns: [],
        }),
      },
    ],
  });

test("only a policy source is listed as found, and every claim still shows", () => {
  expect(found("4.2", "lin_97c0bc73", "10001", "9.9", "Limits")).toEqual({
    text: "Policy found 4.2 and Limits",
    details: [
      "About 4.2.",
      "About lin_97c0bc73.",
      "About 10001.",
      "About 9.9.",
      "About Limits.",
    ],
  });
  expect(found("lin_97c0bc73", "10001")?.text).toBe("Policy read the order");
  expect(found()?.text).toBe("Policy found nothing");
});

test("a list of clauses reads as a list", () => {
  const under = (...clauses: string[]) =>
    proposed(
      {
        action: "reply_only",
        orderNumber: null,
        amountCents: null,
        clauses,
      },
      "USD",
    );
  const reply = "a reply without changing anything";
  expect(under()).toBe(reply);
  expect(under("4.1")).toBe(`${reply} under 4.1`);
  expect(under("4.1", "4.2")).toBe(`${reply} under 4.1 and 4.2`);
  expect(under("4.1", "4.2", "4.4", "1.2")).toBe(
    `${reply} under 4.1, 4.2, 4.4 and 1.2`,
  );
});
