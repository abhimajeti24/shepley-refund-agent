import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "vitest";
import { GET } from "@/app/.well-known/security.txt/route";
import { defaultLimits } from "@/gate/limits";
import { product } from "@/lib/product";
import unnoticed from "../evals/unnoticed.json";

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

  test("the server calls Razorpay and Shopify itself, and nothing else by an address", () => {
    // The two in components/ run in the browser and ask this site.
    expect(having(/\bfetch\(/).filter((f) => !/components\//.test(f))).toEqual([
      "src/billing/razorpay.ts",
      "src/shop/razorpay.ts",
      "src/shopify/calls.ts",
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

describe("docs/THREAT-MODEL.md", () => {
  const model = readFileSync("docs/THREAT-MODEL.md", "utf8");

  test("every proof it names is there", () => {
    const named =
      model.match(/(tests|e2e|\.github)\/[\w/.-]+\.(ts|yml)/g) ?? [];
    expect(named.length).toBeGreaterThan(25);
    for (const file of named) expect(existsSync(file), file).toBe(true);
    const rows = model.split("\n").filter((l) => /^\| [^-]/.test(l));
    for (const row of rows.slice(1)) expect(row).toMatch(/`(tests|\.github)/);
  });

  test("its numbers are those the attack tests hold", () => {
    const most = Object.values(unnoticed);
    const top = (of: "refundCents" | "replacementCents") =>
      Math.max(...most.map((m) => m[of])) / 100;
    expect(model).toContain(
      `At most $${top("refundCents")} as a refund and goods worth $${top("replacementCents")} as a replacement**, over all ${most.length}`,
    );
    const nothing = most.filter(
      (m) => !m.refundCents && !m.replacementCents && !m.returnLabel,
    );
    expect(model).toContain(
      `No money, no goods and no label for ${nothing.length} of the ${most.length}`,
    );
    expect(model).toContain(`A reply for all ${most.length}.`);
    expect(model).toContain(
      `after ${defaultLimits.volume.customerActions90d} actions for one customer in 90 days, or once $${defaultLimits.volume.workspaceDailyCents / 100} has gone out`,
    );
  });
});

test("security.txt says where to report, names no person and ends within a year", async () => {
  const text = await GET().text();
  expect(text).toMatch(
    /^Contact: https:\/\/github\.com\/\S+\/advisories\/new$/m,
  );
  expect(text).toContain(product.repo);
  expect(text).not.toContain("@");
  const ends = Date.parse(text.match(/^Expires: (\S+)$/m)?.[1] ?? "");
  const days = (ends - Date.now()) / 86_400_000;
  expect(days).toBeGreaterThan(300);
  expect(days).toBeLessThan(365);
});
