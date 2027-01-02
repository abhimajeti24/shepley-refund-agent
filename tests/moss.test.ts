import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { FRAMES, MOVES } from "../src/app/(site)/gather-scene";

test("public/moss/ holds every frame the gather asks for, the stills and the poses", () => {
  expect(FRAMES).toBe(60);
  const frames = Array.from(
    { length: FRAMES },
    (_, i) => `gather-${String(i).padStart(2, "0")}.webp`,
  );
  const stills = ["still-1.webp", "still-2.webp", "still-3.webp"];
  const poses = ["asking", "done", "resting", "stuck", "working"];
  expect(readdirSync("public/moss").sort()).toEqual(
    [...frames, ...stills, ...poses.map((pose) => `${pose}.webp`)].sort(),
  );
});

// The style sheet decides what is shown, and the script what is loaded.
test("the script and the style sheet ask the same question of the window", () => {
  const bare = (css: string) => css.replace(/\s/g, "");
  expect(bare(readFileSync("src/app/globals.css", "utf8"))).toContain(
    bare(`@custom-variant moves { @media ${MOVES} {`),
  );
});

test("each pose stands where the design puts it, and nowhere else", () => {
  const sources = import.meta.glob<string>("../src/**/*.tsx", {
    query: "?raw",
    import: "default",
    eager: true,
  });
  const places = Object.entries(sources).flatMap(([file, source]) =>
    [...source.matchAll(/<Moss\s+pose="(\w+)"/g)].map(
      ([, pose]) => `${pose}: ${file.replace("../src/", "")}`,
    ),
  );
  expect(places.sort()).toEqual([
    "asking: app/(site)/demo.tsx",
    "done: app/(site)/demo.tsx",
    "done: app/(site)/sections.tsx",
    "resting: app/(app)/asks/screen.tsx",
    "stuck: app/not-found.tsx",
    "working: app/(auth)/sign-in/page.tsx",
    "working: app/(site)/demo.tsx",
    "working: app/(site)/sections.tsx",
  ]);
});
