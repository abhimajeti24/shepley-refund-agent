import { readFileSync } from "node:fs";
import type { Page } from "@playwright/test";
import type { Demo } from "../src/site/demo";
import { expect, test } from "./fixtures";
import { inspect } from "./inspect";

const demo: Demo = JSON.parse(readFileSync("src/site/demo.json", "utf8"));

const first = (page: Page) =>
  page.getByRole("region", { name: "It asks once." });
const next = (page: Page) =>
  page.getByRole("region", { name: /^The next case/ });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

/** Which section holds an area filled with a colour that means something. */
const fills = (page: Page) =>
  page.evaluate(() => {
    const meaning: Record<string, string> = {
      "rgb(255, 217, 74)": "canary",
      "rgb(249, 180, 194)": "pink",
    };
    return [...document.querySelectorAll("main > section")].map((section) =>
      [...section.querySelectorAll("*")]
        .map((el) => meaning[getComputedStyle(el).backgroundColor])
        .filter(Boolean),
    );
  });

/** What the demo says and shows once its last press decided something. */
async function decided(
  page: Page,
  {
    title,
    said,
    colours,
  }: { title: string; said: string; colours: string[][] },
) {
  await expect(heading(page, title)).toBeFocused();
  await expect(heading(page, title)).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole("status")).toHaveText(said);
  await expect.poll(() => fills(page)).toEqual(colours);
}

const waiting = "Same question. What happens here depends on your answer.";
const replayed = "This case is replayed from a real run too.";

async function approve(page: Page) {
  await button(page, "Approve refund of $95.00").click();
  await decided(page, {
    title: "The refund went out",
    said: "Approved.",
    colours: [[], []],
  });
  await expect(first(page)).toContainText(demo.approved.reply);
  // A yes alone settles nothing for the next customer.
  await expect(next(page)).toContainText(waiting);
}

/** From an open offer: the next case closes with what was just saved. */
async function save(page: Page) {
  await expect(first(page)).toContainText(demo.offer.when);
  await button(page, "Save this answer").click();
  await decided(page, {
    title: "The next case closed by itself",
    said: "Saved. Shepley will use it from now on.",
    colours: [["pink"], ["pink"]],
  });
  await expect(first(page).getByText("Saved by you")).toBeVisible();
  await expect(first(page)).toContainText(demo.offer.when);
  const used = next(page).getByText("Used a saved answer");
  await expect(used).toBeVisible();
  await expect(used.locator("..")).toContainText(demo.offer.ruling);
  await expect(used.locator("..")).toContainText("Saved by you");
  await expect(next(page).getByText("Refunded $54.00")).toBeVisible();
  await expect(next(page)).toContainText(demo.next.saved.reply ?? "none");
  await expect(next(page)).not.toContainText("so it asks");
  await expect(next(page)).toContainText(replayed);
  await expect(page.getByText("Refunded $95.00")).toHaveCount(1);
}

/** The next case waits for a person again, and says why. */
async function asksAgain(page: Page, why: string) {
  await expect(next(page).getByText(why, { exact: true })).toBeVisible();
  await expect(heading(page, "Refund $54.00 on order 10483?")).toBeVisible();
  await expect(next(page)).not.toContainText("Used a saved answer");
  await expect(page.getByText("Refunded $54.00")).toHaveCount(0);
  await expect(next(page)).toContainText(replayed);
}

type Counted = { moves?: number };
/** Counts how often the saved answer really travels from one place to another. */
const countMoves = (page: Page) =>
  page.addInitScript(() => {
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = (update) => {
      const moving = start(update);
      moving.ready.then(() => {
        const answer = document
          .getAnimations()
          .some(
            (a) =>
              (a.effect as KeyframeEffect).pseudoElement ===
              "::view-transition-group(answer)",
          );
        const counted = window as Counted;
        if (answer) counted.moves = (counted.moves ?? 0) + 1;
      });
      return moving;
    };
  });
const moves = (page: Page) =>
  page.evaluate(() => (window as Counted).moves ?? 0);

test("the first screen asks, before any press", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "It asks once.",
  );
  await expect(first(page)).toContainText(demo.first.message);
  await expect(first(page)).toContainText(
    "Replayed from a real run on 23 December 2026. The shop is made up.",
  );
  await expect(heading(page, "Refund $95.00 on order 10482?")).toBeInViewport({
    ratio: 1,
  });
  for (const name of ["Approve refund of $95.00", "Decline"])
    await expect(button(page, name)).toBeInViewport({ ratio: 1 });
  expect(await fills(page)).toEqual([["canary"], []]);
  await expect(next(page)).toContainText(demo.next.saved.message);
  await expect(next(page)).toContainText(waiting);
  await expect(next(page)).toContainText(
    "This ticket is replayed from a real run too.",
  );
  await expect(next(page)).not.toContainText("Used a saved answer");
  await next(page).getByRole("link", { name: "Go up to the question" }).click();
  await expect(heading(page, "Refund $95.00 on order 10482?")).toBeInViewport();
});

test("what the agents found is there to open, and says what was left out", async ({
  page,
}) => {
  await page.goto("/");
  const finding = first(page).getByText(
    demo.first.rows[2].details?.[0] ?? "none",
  );
  await expect(finding).toBeHidden();
  await first(page).getByText("Read what its agents found").click();
  await expect(finding).toBeVisible();
  await expect(
    first(page).getByText(
      "The agents’ own words, as recorded. One line is left out: it only names an internal id of the order.",
    ),
  ).toBeVisible();
});

test("approve and save: the next case closes and cites the visitor's answer, in pink", async ({
  page,
}) => {
  await countMoves(page);
  await page.goto("/");
  await approve(page);
  expect(await moves(page)).toBe(0);
  await save(page);
  expect(await moves(page)).toBe(1);
});

test("approve, not this time: the next case asks and says why; go back and save, and it closes", async ({
  page,
}) => {
  await page.goto("/");
  await approve(page);
  await button(page, "Not this time").click();
  await decided(page, {
    title: "The next case asks again",
    said: "Not saved.",
    colours: [[], []],
  });
  await asksAgain(page, "Nothing was saved, so it asks.");
  await expect(page.getByText("Refunded $95.00")).toHaveCount(1);

  await button(page, "Go back and save").click();
  await expect(heading(page, "Use this answer next time?")).toBeFocused();
  // Nothing was approved again, so nothing says so.
  await expect(page.getByRole("status")).toHaveText("");
  await expect(next(page)).toContainText(waiting);
  await save(page);
});

test("decline: another reply goes out, and the next case asks; go back and approve", async ({
  page,
}) => {
  await page.goto("/");
  await button(page, "Decline").click();
  await decided(page, {
    title: "Why not?",
    said: "",
    colours: [["canary"], []],
  });
  await expect(first(page)).toContainText(demo.declined.reason);
  await button(page, "Cancel").click();
  await expect(heading(page, "Refund $95.00 on order 10482?")).toBeFocused();

  await button(page, "Decline").click();
  await button(page, "Decline").click();
  await decided(page, {
    title: "A reply went out instead",
    said: "Declined.",
    colours: [[], []],
  });
  await expect(first(page)).toContainText(demo.declined.reply);
  await expect(first(page)).not.toContainText(demo.approved.reply);
  await expect(first(page)).toContainText(
    "What came after the no is replayed too, from a real run on 23 December 2026.",
  );
  await expect(page.getByText("Refunded $95.00")).toHaveCount(0);
  await first(page).getByRole("link", { name: "See the next case" }).click();
  await expect(heading(page, "The next case asks again")).toBeInViewport();
  await asksAgain(page, "A no isn’t saved, so it asks.");

  await button(page, "Go back and approve").click();
  await decided(page, {
    title: "Refund $95.00 on order 10482?",
    said: "",
    colours: [["canary"], []],
  });
  await expect(first(page)).not.toContainText(demo.declined.reply);
  await approve(page);
  await save(page);
});

test("the browser's Back after See the next case keeps the decline, and the buttons still work", async ({
  page,
}) => {
  await page.goto("/");
  await button(page, "Decline").click();
  await button(page, "Decline").click();
  const on = first(page).getByRole("link", { name: "See the next case" });
  await on.click();
  await expect(page).toHaveURL("/#next");
  await expect(on).not.toBeInViewport();

  await page.goBack();
  await expect(page).toHaveURL("/");
  // Long enough for a router that wanted to load the page again.
  await page.waitForLoadState("networkidle");
  await expect(on).toBeInViewport();
  await expect(first(page)).toContainText(demo.declined.reply);
  await asksAgain(page, "A no isn’t saved, so it asks.");

  await button(page, "Go back and approve").click();
  await expect(heading(page, "Refund $95.00 on order 10482?")).toBeFocused();
  await approve(page);
  await save(page);
});

test("pressing Approve twice refunds once, and saves nothing", async ({
  page,
}) => {
  await page.goto("/");
  await button(page, "Approve refund of $95.00").dblclick();
  await expect(page.getByText("Refunded $95.00")).toHaveCount(1);
  await expect(button(page, "Save this answer")).toBeVisible();
  await expect(next(page)).toContainText(waiting);

  await page.reload();
  await button(page, "Decline").dblclick();
  await expect(heading(page, "Why not?")).toBeFocused();
  await expect(page.getByText("A reply went out instead")).toHaveCount(0);

  // Also where the next button happens to appear under the same finger.
  await button(page, "Decline").dispatchEvent("click", { detail: 2 });
  await expect(heading(page, "Why not?")).toBeVisible();
});

test("a reload starts over", async ({ page }) => {
  await page.goto("/");
  await approve(page);
  await save(page);
  await page.reload();
  await expect(button(page, "Approve refund of $95.00")).toBeEnabled();
  expect(await fills(page)).toEqual([["canary"], []]);
  await expect(next(page)).toContainText(waiting);
  await expect(page.getByText("Refunded $95.00")).toHaveCount(0);
});

test("by keyboard alone", async ({ page }) => {
  /** Tabs on from wherever the last press left the focus, and presses. */
  async function reach(name: string, tabs: number) {
    for (let i = 0; i < tabs; i++) {
      await page.keyboard.press("Tab");
      const there = await button(page, name).evaluate(
        (el) => el === document.activeElement,
      );
      if (there) return page.keyboard.press("Enter");
    }
    throw new Error(`${tabs} tabs never reached ${name}`);
  }
  await page.goto("/");
  await expect(button(page, "Decline")).toBeEnabled();
  await reach("Decline", 8);
  await expect(heading(page, "Why not?")).toBeFocused();
  await reach("Cancel", 2);
  await expect(heading(page, "Refund $95.00 on order 10482?")).toBeFocused();
  await reach("Approve refund of $95.00", 1);
  await expect(heading(page, "The refund went out")).toBeFocused();
  await reach("Not this time", 2);
  await expect(heading(page, "The next case asks again")).toBeFocused();
  await reach("Go back and save", 1);
  await expect(heading(page, "Use this answer next time?")).toBeFocused();
  await reach("Save this answer", 1);
  await expect(heading(page, "The next case closed by itself")).toBeFocused();
});

test("with reduced motion nothing moves, and all of it is there", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await countMoves(page);
  await page.goto("/");
  await approve(page);
  await save(page);
  expect(await moves(page)).toBe(0);
});

test("at 375 px the question comes before what led to it", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto("/");
  const top = async (text: string) =>
    (await first(page).getByText(text).first().boundingBox())?.y ?? 0;
  const question = await top("Refund $95.00 on order 10482?");
  expect(question).toBeGreaterThan(await top(demo.first.message));
  expect(question).toBeLessThan(await top(demo.first.rows[0].text));
  // After each press the next buttons are on the screen, not only the heading.
  const seen = (name: string) =>
    expect(button(page, name)).toBeInViewport({ ratio: 1 });
  await button(page, "Decline").click();
  await seen("Decline");
  await seen("Cancel");
  await button(page, "Cancel").click();
  await approve(page);
  await seen("Save this answer");
  // The question that waits is now the second one, so the link leads there.
  await next(page).getByRole("link", { name: "Go up to the question" }).click();
  await expect(heading(page, "Use this answer next time?")).toBeInViewport({
    ratio: 1,
  });
  await seen("Save this answer");
  await button(page, "Not this time").click();
  await seen("Go back and save");
  await asksAgain(page, "Nothing was saved, so it asks.");
  await button(page, "Go back and save").click();
  await seen("Save this answer");
  await save(page);
});

test("the page asks the server for nothing but the session check", async ({
  page,
}) => {
  const asked: string[] = [];
  page.on("request", (r) => {
    if (["fetch", "xhr", "document"].includes(r.resourceType()))
      asked.push(new URL(r.url()).pathname);
  });
  await page.goto("/");
  await approve(page);
  await button(page, "Not this time").click();
  await button(page, "Go back and save").click();
  await save(page);
  await page.waitForLoadState("networkidle");
  expect(asked).toEqual(["/", "/api/auth/get-session"]);
});

test.describe("without scripts", () => {
  test.use({ javaScriptEnabled: false });

  test("the case and its question can be read, and the buttons say why they are off", async ({
    page,
  }) => {
    await page.goto("/");
    await expect(first(page)).toContainText(demo.first.message);
    await expect(heading(page, "Refund $95.00 on order 10482?")).toBeVisible();
    await expect(button(page, "Approve refund of $95.00")).toBeDisabled();
    await expect(button(page, "Decline")).toBeDisabled();
    // Not getByText, which never looks inside a noscript.
    const why = page.locator("noscript p");
    await expect(why).toBeVisible();
    await expect(why).toHaveText(
      "These buttons need scripts, and scripts are off here.",
    );
    await expect(next(page)).toContainText(demo.next.saved.message);
  });
});

test("nothing serious for accessibility, before and after each path", async ({
  page,
}) => {
  await page.goto("/");
  await expect(button(page, "Decline")).toBeEnabled();
  await inspect(page, "before any press");
  await button(page, "Decline").click();
  await inspect(page, "about to decline");
  await button(page, "Decline").click();
  await inspect(page, "declined");
  await button(page, "Go back and approve").click();
  await button(page, "Approve refund of $95.00").click();
  await inspect(page, "approved");
  await button(page, "Not this time").click();
  await inspect(page, "not saved");
  await button(page, "Go back and save").click();
  await button(page, "Save this answer").click();
  await expect(heading(page, "The next case closed by itself")).toBeFocused();
  await first(page).getByText("Read what its agents found").click();
  await inspect(page, "saved");
});
