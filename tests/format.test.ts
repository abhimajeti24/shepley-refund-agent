import { expect, test } from "vitest";
import {
  actionsInWords,
  day,
  daysLate,
  dollars,
  leftAsIs,
  whenInWords,
} from "@/lib/format";
import { any, lateYes } from "./helpers/answers";

test("money keeps its cents", () => {
  expect(dollars(8400)).toBe("$84.00");
  expect(dollars(123456)).toBe("$1,234.56");
});

test("days are read in UTC, whatever the server's clock is set to", () => {
  expect(day(new Date("2026-12-03T23:59:00Z"))).toBe("3 Dec 2026");
});

test("late counts calendar days and is never negative", () => {
  const due = new Date("2026-11-24T18:00:00Z");
  expect(daysLate(due, new Date("2026-12-03T09:00:00Z"))).toBe(9);
  expect(daysLate(due, new Date("2026-11-24T23:00:00Z"))).toBe(0);
  expect(daysLate(due, new Date("2026-11-20T09:00:00Z"))).toBe(0);
});

test("a saved answer's conditions read as one sentence", () => {
  expect(whenInWords(lateYes.when)).toBe(
    "when the parcel was at least 1 day late and it was reported within 30 days of delivery",
  );
  expect(
    whenInWords({
      ...any,
      intent: "cancel",
      daysSinceOrderAtMost: 2,
      orderStatus: "in_transit",
      category: "tents",
    }),
  ).toBe(
    "when the customer wants to cancel and it was reported within 2 days of ordering and the order is on its way and the product type is tents",
  );
  expect(whenInWords(any)).toBe("whenever this question comes up");
});

test("what a saved answer allows reads as a choice", () => {
  expect(actionsInWords(["refund", "replacement"])).toBe(
    "Refund or replacement",
  );
  expect(actionsInWords(["reply_only"])).toBe("Reply only");
});

test("what a wrong mark leaves is true of what was done, and of what is in doubt", () => {
  expect(leftAsIs("refund", "done")).toBe(
    "The refund on this case is not taken back.",
  );
  expect(leftAsIs("store_credit", "done")).toBe(
    "The store credit on this case is not taken back.",
  );
  for (const [action, noun] of [
    ["refund", "refund"],
    ["replacement", "replacement"],
    ["store_credit", "store credit"],
    ["reply_only", "reply"],
  ] as const)
    expect(leftAsIs(action, "in_doubt")).toBe(
      `The ${noun} on this case may or may not have gone through. This does not change it.`,
    );
});
