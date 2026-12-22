import { describe, expect, test } from "vitest";
import { clauseText, limitsText, policies, quoteFits } from "@/shop/policy";

const late = "It must be reported within 30 days of ordering.";

describe("the policy's own words", () => {
  test("a clause is its sentence, without the number", () => {
    expect(clauseText("4.2")).toBe(late);
    expect(clauseText("9.9")).toBeNull();
    expect(clauseText("4.2 It")).toBeNull();
    expect(clauseText("4.2", 2)).toBeNull();
    expect(policies[1]).toContain(`4.2 ${late}`);
    expect(limitsText).toContain("- Refund: $100\n");
  });

  test("a quote fits despite curly quotes, spacing and its clause number", () => {
    expect(
      quoteFits(
        "4.2",
        "“4.2 It must be  reported within 30 days of ordering.”",
      ),
    ).toBe(true);
    // The number may stand outside the quote marks.
    expect(quoteFits("4.2", `4.2 “${late}”`)).toBe(true);
    expect(quoteFits("4.2", "reported within 30 days")).toBe(true);
    expect(quoteFits("Limits", "Refund: $100")).toBe(true);
  });

  test("a quote that is not word for word in its source does not fit", () => {
    expect(
      quoteFits("4.2", "It must be reported within 60 days of ordering."),
    ).toBe(false);
    expect(quoteFits("4.1", late)).toBe(false);
    expect(quoteFits("9.9", late)).toBe(false);
    // The number of another clause is not this one's.
    expect(quoteFits("4.2", `4.1 ${late}`)).toBe(false);
    // Cut inside a word or a number, it says something else.
    expect(quoteFits("Limits", "Refund: $10")).toBe(false);
    expect(quoteFits("4.2", "“”")).toBe(false);
  });
});
