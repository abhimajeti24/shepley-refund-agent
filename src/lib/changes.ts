// What a saved version changed, in words. The browser reads this too.
import type { Limits } from "@/gate/limits";
import { shortDollars } from "./format";

/** The actions that can have a limit, in the order of the screen. */
export const limited = [
  "refund",
  "store_credit",
  "replacement",
  "cancel_order",
  "return_label",
] as const;
export const limitNames: Record<(typeof limited)[number], string> = {
  refund: "Refund",
  store_credit: "Store credit",
  replacement: "Replacement",
  cancel_order: "Cancelling an order",
  return_label: "Return labels",
};

const amount = (cents: number | null) =>
  cents === null ? "no limit" : shortDollars(cents);

/** Each difference in a line of its own, such as "Refund: $100 to $50". */
export function limitChanges(before: Limits, after: Limits): string[] {
  const lines = limited.flatMap((action) => {
    const [was, is] = [before[action], after[action]];
    return [
      was.maxCents !== is.maxCents &&
        `${limitNames[action]}: ${amount(was.maxCents)} to ${amount(is.maxCents)}`,
      was.alwaysAsk !== is.alwaysAsk &&
        `${limitNames[action]}: ${is.alwaysAsk ? "" : "no longer "}always ask`,
    ];
  });
  const [was, is] = [before.volume, after.volume];
  return [
    ...lines,
    was.customerActions90d !== is.customerActions90d &&
      `Actions for one customer in 90 days: ${was.customerActions90d} to ${is.customerActions90d}`,
    was.workspaceDailyCents !== is.workspaceDailyCents &&
      `Total for one day: ${amount(was.workspaceDailyCents)} to ${amount(is.workspaceDailyCents)}`,
  ].filter((line) => typeof line === "string");
}
