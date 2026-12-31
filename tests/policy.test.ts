import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import {
  type Book,
  builtIn,
  builtInDays,
  clauseText,
  limits,
  partsOf,
  quoteFits,
  writeLimits,
  writePolicy,
} from "@/shop/policy";

const read = (name: string) =>
  readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");

const late = "It must be reported within 30 days of ordering.";

describe("the policy's own words", () => {
  test("a clause is its sentence, without the number", () => {
    expect(clauseText("4.2", builtIn)).toBe(late);
    expect(clauseText("9.9", builtIn)).toBeNull();
    expect(clauseText("4.2 It", builtIn)).toBeNull();
    expect(builtIn.policy).toContain(`4.2 ${late}`);
    expect(builtIn.limits).toContain("- Refund: $100\n");
  });

  test("a quote fits despite curly quotes, spacing and its clause number", () => {
    expect(
      quoteFits(
        "4.2",
        "“4.2 It must be  reported within 30 days of ordering.”",
        builtIn,
      ),
    ).toBe(true);
    // The number may stand outside the quote marks.
    expect(quoteFits("4.2", `4.2 “${late}”`, builtIn)).toBe(true);
    expect(quoteFits("4.2", "reported within 30 days", builtIn)).toBe(true);
    expect(quoteFits("Limits", "Refund: $100", builtIn)).toBe(true);
  });

  test("a quote that is not word for word in its source does not fit", () => {
    expect(
      quoteFits(
        "4.2",
        "It must be reported within 60 days of ordering.",
        builtIn,
      ),
    ).toBe(false);
    expect(quoteFits("4.1", late, builtIn)).toBe(false);
    expect(quoteFits("9.9", late, builtIn)).toBe(false);
    // The number of another clause is not this one's.
    expect(quoteFits("4.2", `4.1 ${late}`, builtIn)).toBe(false);
    // Cut inside a word or a number, it says something else.
    expect(quoteFits("Limits", "Refund: $10", builtIn)).toBe(false);
    expect(quoteFits("4.2", "“”", builtIn)).toBe(false);
  });
});

const days = {
  returnDays: 45,
  reportDays: 60,
  lostAfterDays: 10,
  priceClaimDays: 1,
};
const own = Array.from({ length: 10 }, (_, i) => `Own rule ${i + 1}.`);
const other: Book = {
  policyVersion: 2,
  limitsVersion: 1,
  days,
  policy: writePolicy(days, own),
  shop: "Moss Bikes, an online shop that sells in US dollars",
  currency: "USD",
  limits: writeLimits(limits, "USD", days),
};

describe("a policy written from numbers", () => {
  test("the built-in numbers give version 1, byte for byte", () => {
    expect(writePolicy(builtInDays, [])).toBe(read("policy-v1.txt"));
    expect(writeLimits(limits, "USD", builtInDays)).toBe(read("limits-v1.txt"));
    expect(builtIn).toEqual({
      policyVersion: 1,
      limitsVersion: 0,
      shop: "Tarn & Field, an online outdoor shop",
      currency: "USD",
      days: builtInDays,
      policy: read("policy-v1.txt"),
      limits: read("limits-v1.txt"),
    });
  });

  test("other days stand in their clauses", () => {
    expect(clauseText("2.1", other)).toContain("within 45 days of delivery");
    expect(clauseText("2.2", other)).toContain("more than 45 days ago");
    expect(clauseText("4.2", other)).toContain("within 60 days of ordering");
    expect(clauseText("5.1", other)).toContain("10 or more days after");
    expect(clauseText("7.1", other)).toContain("Within 1 day of ordering");
    expect(other.limits).toContain("after its 1 day,");
  });

  test("the shop's own clauses are section 8", () => {
    expect(writePolicy(days, ["Gift cards are final."])).toMatch(
      /\n\n8 This shop's own rules\n8\.1 Gift cards are final\.$/,
    );
    expect(clauseText("8.1", other)).toBe("Own rule 1.");
    expect(clauseText("8.10", other)).toBe("Own rule 10.");
    expect(clauseText("8.11", other)).toBeNull();
    expect(quoteFits("8.10", "Own rule 10.", other)).toBe(true);
    expect(quoteFits("8.10", "Own rule 10.", builtIn)).toBe(false);
  });

  test("the text comes apart into its parts, and nothing is lost", () => {
    const numbered = ({ number, words }: { number: string; words: string }) =>
      `${number} ${words}`;
    for (const { policy } of [builtIn, other])
      expect(
        partsOf(policy)
          .map((p) => [p, ...p.clauses].map(numbered).join("\n"))
          .join("\n\n"),
      ).toBe(policy);
    expect(partsOf(builtIn.policy)[2]).toEqual({
      number: "3",
      words: "Final sale",
      clauses: [
        {
          number: "3.1",
          words: "Final-sale items cannot be returned, exchanged or refunded.",
        },
      ],
    });
    expect(partsOf(other.policy)[7]).toMatchObject({
      number: "8",
      words: "This shop's own rules",
      clauses: { length: 10, 0: { number: "8.1", words: "Own rule 1." } },
    });
  });

  test("an amount is written in dollars, with cents only when it has some", () => {
    const text = writeLimits(
      { ...limits, refund: 0, store_credit: 1250 },
      "USD",
      builtInDays,
    );
    expect(text).toContain("- Refund: $0\n");
    expect(text).toContain("- Store credit: $12.50\n");
  });

  test("what a person always sees is said under the amounts", () => {
    expect(
      writeLimits(limits, "USD", days, ["refund", "return_label"]),
    ).toContain(
      "- Cancelling an order: $200\nWhatever the amount, a person sees every refund and return label.\n\n",
    );
    expect(writeLimits(limits, "USD", days, [])).not.toContain(
      "Whatever the amount",
    );
  });
});
