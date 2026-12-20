import { expect, test } from "vitest";
import { day, daysLate, dollars } from "@/lib/format";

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
