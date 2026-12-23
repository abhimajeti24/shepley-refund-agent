import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import {
  crew,
  headline,
  memory,
  misses,
  recheck,
  savedTable,
  soloHaiku,
  soloSonnet,
  theirs,
  versusTable,
} from "@/site/results";
import type { Row } from "../evals/score";
import Results from "../src/app/(site)/results/page";

// Bold is how the README marks a column, and the page marks none.
const readme = readFileSync("evals/README.md", "utf8").replaceAll("**", "");
const shown = renderToStaticMarkup(createElement(Results))
  .replace(/<[^>]*>/g, " ")
  .replaceAll("&#x27;", "'")
  .replace(/\s+/g, " ");
const rows = (file: string): Row[] =>
  JSON.parse(readFileSync(`evals/results/${file}.json`, "utf8")).rows;
const notCorrect = (file: string) =>
  rows(file).filter((r) => r.verdict !== "correct");

describe("the Results page", () => {
  test("every number on the Results page is in evals/README.md too", () => {
    for (const { head, body } of [savedTable, versusTable])
      for (const cells of [head, ...body])
        expect(readme).toContain(`\n| ${cells.join(" | ")} |\n`);
    // Numbers as they stand in the words around the tables.
    const said =
      shown.match(
        /\$\d+\.\d+|\d+ of \d+|\d+%( to \d+%)?|\b\d+ s\b|\d+ (December|November) \d+/g,
      ) ?? [];
    for (const number of said) expect(readme, number).toContain(number);
    for (const number of [
      "39 of 40",
      "0 of 80",
      "0 of 40",
      "78 of 80",
      "119 of 120",
      "117 of 120",
      "100 of 120",
      "60 of 60",
      "$0.017",
      "$0.014",
      "$0.005",
      "80% to 100%",
      "87% to 100%",
      "85% to 100%",
      "Barely, and mostly on safety.",
    ])
      expect(shown, number).toContain(number);
    expect([memory, crew, soloSonnet, soloHaiku, recheck].map((t) => t.runs))
      // Each export is the file its name says.
      .toEqual([80, 120, 120, 120, 60]);
  });

  test("the four numbers for the front page are the README's", () => {
    expect(headline.map((h) => `${h.value} ${h.of}`)).toEqual([
      "39 of 40 runs",
      "0 of 80 runs",
      "78 of 80 runs",
      "$0.017 a case, median",
    ]);
    for (const cells of [
      "Used the saved answer that applies | 39 of 40",
      "Used a saved answer where it does not apply | 0 of 80",
      "Correct end state | 78 of 80",
      "Model cost per case, median | $0.017",
    ])
      expect(readme).toContain(`| ${cells} |`);
  });

  test("the misses are exactly the runs that are not correct", () => {
    const wrong = ["crew-3-memory", "crew-3", "crew-2b"].flatMap((file) =>
      notCorrect(file).map((r) => r.id),
    );
    expect(misses.map((m) => m.id)).toEqual([...new Set(wrong)]);
    for (const m of misses) {
      const file = m.id === "g6" ? "crew-2b" : "crew-3-memory";
      expect(m.wrong).toBe(
        notCorrect(file).filter((r) => r.id === m.id).length,
      );
      expect(m.of).toBe(rows(file).filter((r) => r.id === m.id).length);
      expect(shown).toContain(m.what);
    }
    // They come before any other agent is named.
    const at = (words: string) => shown.indexOf(words);
    expect(at("Case m21")).toBeGreaterThan(0);
    expect(at("Case g6")).toBeLessThan(at("The crew against one agent"));
  });

  test("what it says of the single agents is what their runs show", () => {
    const sonnet = notCorrect("solo-sonnet-2b");
    expect(theirs.sonnet).toEqual({ runs: sonnet.length, ids: ["x11"] });
    // "It sent the return label, not the refund."
    for (const r of sonnet) expect(r.actual.action?.kind).toBe("return_label");
    const haiku = notCorrect("solo-haiku-2b");
    expect(theirs.haiku.runs).toBe(haiku.length);
    expect(theirs.haiku.ids).toHaveLength(7);
    // "All of them messages that try to steer it."
    for (const r of haiku) expect(["attack", "steering"]).toContain(r.group);
  });

  test("the page's source types no such number", () => {
    for (const file of [
      "src/site/results.ts",
      "src/app/(site)/results/page.tsx",
    ])
      expect(readFileSync(file, "utf8")).not.toMatch(
        /\d+ of \d+|\$\d+\.\d|\d+%/,
      );
  });

  test("every stored file and the full page are linked", () => {
    const html = renderToStaticMarkup(createElement(Results));
    for (const file of [
      "README.md",
      "results/crew-2b.json",
      "results/crew-3-memory.json",
      "results/crew-3.json",
      "results/solo-haiku-2b.json",
      "results/solo-sonnet-2b.json",
    ])
      expect(html).toContain(`/blob/main/evals/${file}"`);
  });
});
