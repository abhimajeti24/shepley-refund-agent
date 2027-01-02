import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";

// globals.css is the only place colours are written down, so read them from it.
const css = readFileSync("src/app/globals.css", "utf8");
const colours = (block: string) =>
  Object.fromEntries(
    [...block.matchAll(/--color-([\w-]+):\s*(#[0-9a-f]{6})\b/gi)].map((m) => [
      m[1],
      m[2],
    ]),
  );
const [lightCss, afterDark = ""] = css.split("prefers-color-scheme: dark");
const light = colours(lightCss);
const dark = { ...light, ...colours(afterDark.split("\n}")[0]) };

function luminance(hex: string) {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = Number.parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string) {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

test("the contrast maths is right", () => {
  expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 5);
  expect(contrast("#777777", "#ffffff")).toBeCloseTo(4.48, 2);
});

const text = [
  ["ink", "paper"],
  ["ink", "sheet"],
  ["slate", "paper"],
  ["slate", "sheet"],
  ["ink", "rail"],
  ["slate", "rail"],
  ["carbon", "paper"],
  ["carbon", "sheet"],
  ["red", "paper"],
  ["red", "sheet"],
  ["green", "paper"],
  ["green", "sheet"],
  ["on-fill", "canary"],
  ["on-fill", "pink"],
  ["on-carbon", "carbon"],
];
describe.each([
  ["light", light],
  ["dark", dark],
])("%s", (_name, colour) => {
  test.each(text)("%s on %s is readable", (fg, bg) =>
    expect(contrast(colour[fg], colour[bg])).toBeGreaterThanOrEqual(4.5));
  test.each(["paper", "sheet"])("the edge of a control shows on %s", (bg) =>
    expect(contrast(colour.edge, colour[bg])).toBeGreaterThanOrEqual(3));
});

test("the two themes differ where they should", () => {
  expect(dark.sheet).not.toBe(light.sheet);
  expect(dark.canary).toBe(light.canary);
  expect(dark.pink).toBe(light.pink);
});

test("what stands on a fill keeps the light theme's colours", () => {
  const [, onFill = ""] = css.split("@utility on-fill {");
  const kept = colours(onFill.split("\n}")[0]);
  expect(Object.keys(kept)).toContain("carbon");
  expect(light).toMatchObject(kept);
});

test("no colour is written anywhere else", () => {
  const files = import.meta.glob<string>("../src/**/*.{ts,tsx}", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  expect(Object.keys(files).length).toBeGreaterThan(10);
  const found = Object.entries(files).filter(([, source]) =>
    /["'`[ ]#[0-9a-f]{3,8}\b|\b(rgb|hsl|oklch)a?\(/i.test(source),
  );
  expect(found.map(([file]) => file)).toEqual([]);
});
