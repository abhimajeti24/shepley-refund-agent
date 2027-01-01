// What a saved version changed, in words. The browser reads this too.
import type { Limits } from "@/gate/limits";
import type { Days } from "@/shop/policy";
import type { PolicyDraft } from "@/shop/policy-save";
import type { Currency } from "@/shop/store";
import { plural, shortMoney } from "./format";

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
/** Beside the shop's total for a day, for who sets it and who only reads it. */
export const shopDayNote =
  "Counts money. Replacements and return labels add nothing to it.";

/** Said in place of the limits until the store's currency is known. */
export const CONNECT_FIRST =
  "Connect Shopify first. Limits are in your store's currency.";

/** The limits as the page shows them: what, how much, and a note on one. */
export function limitWords(
  limits: Limits,
  currency: Currency,
): { name: string; value: string; note?: string }[] {
  const { customerActions90d, workspaceDailyCents } = limits.volume;
  const amount = (cents: number, before = "") =>
    limits.unset ? "Not set yet." : before + shortMoney(cents, currency);
  return [
    ...limited.map((action) => {
      const { maxCents, alwaysAsk } = limits[action];
      const alone = maxCents === null ? "Allowed" : amount(maxCents, "Up to ");
      return {
        name: limitNames[action],
        value: alwaysAsk ? "Always ask" : alone,
      };
    }),
    {
      name: "One customer in 90 days",
      value: plural(customerActions90d, "action"),
    },
    {
      name: "The whole shop in a day",
      value: amount(workspaceDailyCents),
      note: shopDayNote,
    },
  ];
}

/** Each difference in a line of its own, such as "Refund: $100 to $50". */
export function limitChanges(
  before: Limits,
  after: Limits,
  currency: Currency,
): string[] {
  if (before.unset) return ["Set for the first time."];
  const amount = (cents: number | null) =>
    cents === null ? "no limit" : shortMoney(cents, currency);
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

/** In the order of the screen, which is the policy's own. */
export const dayNames: Record<keyof Days, string> = {
  returnDays: "Return window",
  reportDays: "Reporting damage",
  lostAfterDays: "Lost parcel",
  priceClaimDays: "Price claims",
};
export const dayCounts = Object.keys(dayNames) as (keyof Days)[];
/** The number of an own clause, from its place in the list. */
export const ownNumber = (place: number) => `8.${place + 1}`;

/** The places of the clauses that both lists have, in the same order in both. */
function kept(before: string[], after: string[]): [number, number][] {
  const from: [number, number][][][] = Array.from(
    { length: before.length + 1 },
    () => Array(after.length + 1).fill([]),
  );
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--) {
      const [skip, add] = [from[i + 1][j], from[i][j + 1]];
      from[i][j] =
        before[i] === after[j]
          ? [[i, j], ...from[i + 1][j + 1]]
          : skip.length >= add.length
            ? skip
            : add;
    }
  return from[0][0];
}

/**
 * Each difference in a line of its own, such as "Return window: 30 days to 45
 * days". A clause that only moved up says so, because its number is what cases name.
 */
export function policyChanges(
  before: PolicyDraft,
  after: PolicyDraft,
): string[] {
  const lines = dayCounts
    .filter((key) => before.days[key] !== after.days[key])
    .map(
      (key) =>
        `${dayNames[key]}: ${plural(before.days[key], "day")} to ${plural(after.days[key], "day")}`,
    );
  const [old, own] = [before.clauses, after.clauses];
  let [i, j] = [0, 0];
  for (const [toOld, toOwn] of [...kept(old, own), [old.length, own.length]]) {
    // What lies between two that were kept, taken side by side.
    for (; i < toOld && j < toOwn; i++, j++)
      lines.push(
        `${ownNumber(i)} ${i === j ? "" : `is now ${ownNumber(j)} and `}changed: "${old[i]}" to "${own[j]}"`,
      );
    for (; i < toOld; i++) lines.push(`${ownNumber(i)} removed: "${old[i]}"`);
    for (; j < toOwn; j++) lines.push(`${ownNumber(j)} added: "${own[j]}"`);
    if (i < old.length && i !== j)
      lines.push(`${ownNumber(i)} is now ${ownNumber(j)}`);
    i++;
    j++;
  }
  return lines;
}
