import { expect, test } from "vitest";
import {
  actionsInWords,
  centsIn,
  day,
  daysLate,
  dollars,
  leftAsIs,
  moment,
  money,
  moneyInText,
  rupees,
  shortMoney,
  whenInWords,
} from "@/lib/format";
import { any, lateYes } from "./helpers/answers";

test("money keeps its cents", () => {
  expect(dollars(8400)).toBe("$84.00");
  expect(dollars(123456)).toBe("$1,234.56");
});

test.each([
  ["USD", 8400, "$84.00", "$84", "$84.00"],
  ["USD", 123_450, "$1,234.50", "$1,234.50", "$1234.50"],
  ["USD", 123_456_750, "$1,234,567.50", "$1,234,567.50", "$1234567.50"],
  ["USD", 0, "$0.00", "$0", "$0.00"],
  ["INR", 8400, "₹84.00", "₹84", "₹84.00"],
  ["INR", 123_450, "₹1,234.50", "₹1,234.50", "₹1,234.50"],
  ["INR", 12_345_650, "₹1,23,456.50", "₹1,23,456.50", "₹1,23,456.50"],
  ["INR", 1_000_000_000, "₹1,00,00,000.00", "₹1,00,00,000", "₹1,00,00,000.00"],
  ["INR", 7, "₹0.07", "₹0.07", "₹0.07"],
] as const)("a shop that sells in %s says %i as %s, %s and %s", (currency, cents, full, short, inText) => {
  expect(money(cents, currency)).toBe(full);
  expect(shortMoney(cents, currency)).toBe(short);
  expect(moneyInText(cents, currency)).toBe(inText);
});

test("rupees have no paise", () => expect(rupees(399_900)).toBe("₹3,999"));

test("a moment says the day, the time and whose time it is", () => {
  expect(moment(new Date("2026-12-24T13:05:59Z"))).toBe(
    "24 December, 13:05 (UTC)",
  );
  expect(moment(new Date("2027-01-01T00:00:00Z"))).toBe(
    "1 January, 00:00 (UTC)",
  );
});

test.each([
  ["42", 4200],
  ["42.5", 4250],
  ["42.50", 4250],
  ["$42", 4200],
  ["1,000", 100_000],
  ["$1,234,567.89", 123_456_789],
  [" 50 ", 5000],
  ["0", 0],
  ["0.07", 7],
  // Never $10,050, and never $0.
  ["100,50", null],
  ["1,00", null],
  // Nobody groups thousands like this, so it is a slip.
  ["0,500", null],
  ["0,050", null],
  ["0,500,000", null],
  ["1000,000", null],
  ["1,000.5,0", null],
  ["1e3", null],
  ["-5", null],
  ["", null],
  ["  ", null],
  ["$", null],
  ["42.505", null],
  ["42.", null],
  ["4 2", null],
  ["€42", null],
  ["12345678", null],
  // Rupees are another amount.
  ["₹42", null],
  ["Rs 42", null],
  ["1,50,000", null],
])("an amount typed as %j in a shop of dollars is %j cents", (text, cents) =>
  expect(centsIn(text, "USD")).toBe(cents));

test.each([
  ["42", 4200],
  ["42.5", 4250],
  ["₹42.50", 4250],
  ["₹ 42", 4200],
  ["Rs 42", 4200],
  ["Rs. 1,500", 150_000],
  ["Rs.42", 4200],
  ["rs 42", 4200],
  [" 50 ", 5000],
  ["0", 0],
  ["0.07", 7],
  ["1,000", 100_000],
  // A lakh and a half, as either groups it.
  ["1,50,000", 15_000_000],
  ["150,000", 15_000_000],
  ["150000", 15_000_000],
  ["12,34,567.50", 123_456_750],
  ["1,234,567.50", 123_456_750],
  ["1,00,00,000", 1_000_000_000],
  ["10,000,000", 1_000_000_000],
  ["10000000", 1_000_000_000],
  // The most that the database holds, and what is more.
  ["2,14,74,836.47", 2_147_483_647],
  ["2,14,74,836.48", null],
  ["21,474,836.48", null],
  ["99999999.99", null],
  // A comma that groups in neither way.
  ["1,50,00", null],
  ["15,0000", null],
  ["1,5,000", null],
  ["1,500,00", null],
  ["1,50,000,000", null],
  ["100,50", null],
  ["1,00", null],
  ["0,500", null],
  ["0,50,000", null],
  ["1000,000", null],
  [",500", null],
  ["1,,000", null],
  ["$42", null],
  ["€42", null],
  ["Rs.. 42", null],
  ["R 42", null],
  ["₹₹42", null],
  ["₹", null],
  ["Rs", null],
  ["", null],
  ["  ", null],
  ["1e3", null],
  ["-5", null],
  ["42.505", null],
  ["42.", null],
  ["4 2", null],
])("an amount typed as %j in a shop of rupees is %j paise", (text, paise) =>
  expect(centsIn(text, "INR")).toBe(paise));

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
