import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";

const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => join(dir, f).replaceAll("\\", "/"));
const having = (what: RegExp) =>
  files("src").filter((f) => what.test(readFileSync(f, "utf8")));

describe("what the code never does", () => {
  test("no screen puts text into a page as markup", () => {
    // React writes text as text. These are the ways around that.
    expect(
      having(/dangerouslySetInnerHTML|\.(inner|outer)HTML|insertAdjacentHTML/),
    ).toEqual([]);
  });

  test("no text is ever run as code", () => {
    expect(having(/\beval\(|new Function\(/)).toEqual([]);
  });

  test("the server calls Razorpay itself, and nothing else by an address", () => {
    // The two in components/ run in the browser and ask this site.
    expect(having(/\bfetch\(/).filter((f) => !/components\//.test(f))).toEqual([
      "src/billing/razorpay.ts",
      "src/shop/razorpay.ts",
    ]);
    expect(having(/from "(node:)?(https?|net|tls|dns|undici)"/)).toEqual([]);
  });
});

describe("the pipeline", () => {
  const flows = readdirSync(".github/workflows").map((f) =>
    readFileSync(join(".github/workflows", f), "utf8"),
  );

  test("every action is pinned to one commit", () => {
    const used = flows.flatMap((f) => f.match(/uses: .*/g) ?? []);
    expect(used.length).toBeGreaterThan(10);
    for (const line of used) expect(line).toMatch(/@[0-9a-f]{40} # v\d/);
  });

  test("no workflow can write to the code, or hands a secret on", () => {
    for (const f of flows) {
      expect(f).toMatch(/^permissions:\n {2}contents: read\n/m);
      expect(f).not.toMatch(/contents: write|pull_request_target|secrets\./);
    }
  });
});
