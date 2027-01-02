import { readFileSync } from "node:fs";
import type { Locator, Page } from "@playwright/test";
import type { Demo } from "../src/site/demo";
import type { Hard } from "../src/site/harder";
import { ACCOUNT, expect, test, withAsks } from "./fixtures";
import { inspect } from "./inspect";

const demo: Demo = JSON.parse(readFileSync("src/site/demo.json", "utf8"));
const harder: Hard[] = JSON.parse(readFileSync("src/site/harder.json", "utf8"));
/** One a section, in order. */
const headings = [
  "It asks once.",
  "The next case",
  "The app starts with what needs you",
  "It works like a sheepdog",
  "What it remembers",
  "What it never does alone",
  "It is sometimes wrong",
  "Run a shop yourself",
];

const first = (page: Page) =>
  page.getByRole("region", { name: "It asks once." });
const next = (page: Page) =>
  page.getByRole("region", { name: /^The next case/ });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { name, exact: true });

/** Which section is, or holds, an area filled with a colour that means something. */
const allFills = (page: Page) =>
  page.evaluate(() => {
    const meaning: Record<string, string> = {
      "rgb(255, 217, 74)": "canary",
      "rgb(249, 180, 194)": "pink",
    };
    return [...document.querySelectorAll("main > section")].map((section) => [
      ...new Set(
        [section, ...section.querySelectorAll("*")]
          .map((el) => meaning[getComputedStyle(el).backgroundColor])
          .filter(Boolean),
      ),
    ]);
  });
/** The two sections of the demo. */
const fills = async (page: Page) => (await allFills(page)).slice(0, 2);

/**
 * The page has stopped gliding. Playwright scrolls a page itself when a button
 * still moves, and clicks in the same frame. Then the browser drops the scroll
 * that the click starts. A press 16 ms later is safe, and no visitor is faster.
 */
const still = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(async () => {
        const before = scrollY;
        await new Promise((done) => setTimeout(done, 100));
        return scrollY - before;
      }),
    )
    .toBe(0);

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
  await still(page);
}

const waiting = "Same question. What happens here depends on your answer.";
const replayed = "This case is replayed from a real run too.";

async function approve(page: Page) {
  await still(page);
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
  await still(page);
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
  await expect(
    next(page).getByText("What came before, in 8 steps"),
  ).toBeVisible();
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
  const steps = first(page).getByRole("listitem").filter({
    hasText: demo.first.rows[0].text,
  });
  await expect(steps).toBeHidden();
  await first(page).getByText("What Shepley did, in 9 steps").click();
  await expect(steps).toBeVisible();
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
  // The second press lands on plain text, which takes the focus with it.
  await button(page, "Decline").dblclick();
  await expect(heading(page, "Why not?")).toBeInViewport();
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
  expect(question).toBeLessThan(await top("What Shepley did"));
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

  test("every section is there", async ({ page }) => {
    await page.goto("/");
    const sections = page.locator("main > section");
    await expect(sections).toHaveCount(headings.length);
    for (const [i, name] of headings.entries())
      await expect(
        sections.nth(i).getByRole("heading", { name, exact: true }),
      ).toBeVisible();
    // The steps open without scripts too.
    await first(page).getByText("What Shepley did").click();
    await expect(first(page).getByRole("listitem").first()).toBeVisible();
  });

  test("so are the tables and the tickets that the page leads to", async ({
    page,
  }) => {
    // What a screen reader is told: which table it is, and every cell under
    // its header.
    const table = (name: string) =>
      page.getByRole("table", { name, exact: true });
    await page.goto("/docs/decides");
    const executor = table("Who can touch what").getByRole("row", {
      name: /^Executor/,
    });
    await expect(executor.getByRole("cell")).toHaveText([
      "No",
      "Yes",
      "No",
      "No",
      "Yes",
    ]);
    await page.goto("/results");
    const intake = table("What a case costs").getByRole("row", {
      name: /^Intake/,
    });
    await expect(intake.getByRole("cell")).toHaveCount(2);
    // A ticket opens without scripts too, and only one at a time.
    const tickets = page.locator('details[name="ticket"]');
    await tickets.nth(3).locator("summary").first().click();
    await expect(tickets.nth(3)).toContainText(harder[3].told.message, {
      useInnerText: true,
    });
    await expect(page.locator('details[name="ticket"][open]')).toHaveCount(1);
  });

  test("the captions are there without scripts", async ({ page }) => {
    await page.goto("/");
    await expectStills(page);
  });
});

test("each of the six tickets can be read, and m34 says it was wrong", async ({
  page,
}) => {
  await page.goto("/results");
  const tickets = page.locator('details[name="ticket"]');
  await expect(tickets).toHaveCount(6);
  for (const [i, h] of harder.entries()) {
    const ticket = tickets.nth(i);
    // The first is open from the start.
    if (i) await ticket.locator("summary").first().click();
    await expect(page.locator('details[name="ticket"][open]')).toHaveCount(1);
    const { ask, reply, message, rows, costMicros } = h.told;
    const cost = (costMicros / 1e6).toFixed(3);
    for (const said of [
      message,
      ask?.question ?? "",
      ...(ask?.why ?? []),
      reply ?? "",
      `Run ${h.run} of ${h.of}, 23 December 2026, $${cost}`,
      h.right ? (ask ? "Asked a person" : "Closed it alone") : "Went wrong",
    ])
      await expect(ticket).toContainText(said, { useInnerText: true });
    // Every step in order, each with the words it quotes.
    await expect(ticket.locator("ol li")).toHaveText(
      rows.map((r) => (r.quote ? `${r.text} \u201c${r.quote}\u201d` : r.text)),
    );
    // It comes before anything else in it.
    const first = await ticket.locator("p").first().innerText();
    expect(/^This one went wrong/.test(first), h.id).toBe(h.id === "m34");
  }
  const last = tickets.last();
  const finding = harder[5].told.rows[0].details?.[0] ?? "none";
  await expect(last.getByText(finding)).toBeHidden();
  await last.getByText("Read what its agents found").click();
  await expect(last.getByText(finding)).toBeVisible();
  await inspect(page, "the last ticket and its findings");
});

test("the page shows the ticket that went wrong, and leads to its steps", async ({
  page,
}) => {
  const link = page.getByRole("link", {
    name: "Read its steps, and 5 more tickets",
  });
  const last = page.locator('details[name="ticket"]').last();
  const arrived = async () => {
    await expect(last.getByText("This one went wrong")).toBeInViewport();
    await expect(
      heading(page, "A new address, answered without asking"),
    ).toBeInViewport({ ratio: 1 });
    await expect(page.locator('details[name="ticket"][open]')).toHaveCount(1);
  };
  const { message, reply } = harder[5].told;
  for (const width of [1280, 375]) {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/");
    const wrong = page.getByRole("article");
    for (const said of ["Went wrong", message, reply ?? "none"])
      await expect(wrong).toContainText(said);
    await link.click();
    await arrived();
    await page.goto("/docs/decides");
    await page.getByRole("link", { name: "one ticket in the tests" }).click();
    await arrived();
  }
  // By keyboard, and the next Tab goes on from there.
  await page.goto("/");
  await link.focus();
  await page.keyboard.press("Enter");
  await arrived();
  await page.keyboard.press("Tab");
  await expect(last.getByText("Read what its agents found")).toBeFocused();
});

// Sections far off the screen are laid out late. Nobody may lose their place by it.
for (const [width, height] of [
  [1280, 800],
  [412, 823],
])
  test.describe(`the place on the page, ${width} px wide`, () => {
    test.use({ viewport: { width, height } });
    /** The heading nearest the top of the window, and how far it is from there. */
    const place = (page: Page) =>
      page.evaluate(
        () =>
          [...document.querySelectorAll("h1, h2")]
            .map((h) => ({
              heading: h.textContent,
              top: h.getBoundingClientRect().top,
            }))
            .sort((a, b) => Math.abs(a.top) - Math.abs(b.top))[0],
      );
    /** It gets there, and is still there once the page has come to rest. */
    async function expectPlace(page: Page, heading: string, top: number) {
      const off = async () => {
        const now = await place(page);
        // A few pixels are nothing, and a round number is easier to read.
        return Math.abs(now.top - top) <= 4 && now.heading === heading
          ? "there"
          : `${now.heading} at ${Math.round(now.top)}, not ${heading} at ${Math.round(top)}`;
      };
      await expect.poll(off).toBe("there");
      await page.waitForTimeout(1_000);
      expect(await off()).toBe("there");
    }

    /**
     * A turn of the wheel returns before the page has moved. This waits until it
     * has, and has stopped, so that whoever measures next sees where it is.
     */
    async function turnWheel(page: Page, by: number) {
      const from = await page.evaluate(() => scrollY);
      let last = from;
      await page.mouse.wheel(0, by);
      await expect
        .poll(
          async () => {
            const now = await page.evaluate(() => scrollY);
            const stopped = now !== from && now === last;
            last = now;
            return stopped;
          },
          { intervals: [100] },
        )
        .toBe(true);
    }

    for (const [way, leave] of [
      [
        "Back after a link",
        async (page: Page, link: Locator) => {
          await link.click();
          await expect(heading(page, "Results")).toBeVisible();
          await page.goBack();
        },
      ],
      [
        "Back after a full load",
        async (page: Page) => {
          await page.goto("/privacy");
          await page.goBack();
          // Next.js writes the address of a page again once it has started. Where
          // that comes now, goBack() takes it for the arrival and is too early.
          await page.waitForURL("/");
        },
      ],
      ["a reload", (page: Page) => page.reload()],
    ] as const)
      test(`${way} keeps it`, async ({ page }) => {
        await page.goto("/");
        await page.waitForLoadState("networkidle");
        const link = page.locator('a[href="/results#wrong"]');
        // Down as a person goes, until the link is well on the screen.
        await expect(async () => {
          await turnWheel(page, 300);
          const box = await link.boundingBox();
          expect(box?.y).toBeLessThan(height * 0.6);
        }).toPass({ intervals: [50] });
        await page.waitForTimeout(500);
        const before = await place(page);
        expect(before.heading).toBe("It is sometimes wrong");
        await leave(page, link);
        await expectPlace(page, "It is sometimes wrong", before.top);
      });

    // The header's Security link led there once, and others may have kept it.
    test("the old address of Security still leads to what it never does", async ({
      page,
    }) => {
      await page.goto("/#security");
      await expectPlace(page, "What it never does alone", 24);
      const banner = page.getByRole("banner");
      const menu = banner.getByRole("button", { name: "Menu" });
      if (await menu.isVisible()) await menu.click();
      await banner.getByRole("link", { name: "Security" }).click();
      await expect(page).toHaveURL("/docs/security");
      await expect(
        page.getByRole("heading", { level: 1, name: "Security" }),
      ).toBeInViewport();
    });
  });

const app = (page: Page) => page.getByRole("region", { name: headings[2] });
const screen = (page: Page, name: RegExp) =>
  app(page)
    .getByRole("img", { name })
    .evaluate(async (el: HTMLImageElement) => {
      await el.decode();
      return `${new URL(el.currentSrc).pathname} ${el.naturalWidth}`;
    });

for (const colorScheme of ["light", "dark"] as const)
  test.describe(`the pictures of the app, ${colorScheme}`, () => {
    test.use({ colorScheme });

    test("are of this theme", async ({ page }) => {
      await page.goto("/");
      await app(page).scrollIntoViewIfNeeded();
      const of = (name: string, wide: number) =>
        `/screens/${name}-${colorScheme}.webp ${wide}`;
      expect(await screen(page, /^Home/)).toBe(of("home", 2000));
      expect(await screen(page, /phone/)).toBe(of("ask", 750));
    });

    // The whole screen would be too small to read there.
    test("are only of a phone on a phone, and no other is loaded", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 375, height: 700 });
      const loaded: string[] = [];
      page.on("request", (r) => loaded.push(new URL(r.url()).pathname));
      await page.goto("/");
      await app(page).getByRole("img").scrollIntoViewIfNeeded();
      await screen(page, /phone/);
      await page.waitForLoadState("networkidle");
      expect(loaded.filter((path) => path.startsWith("/screens/"))).toEqual([
        `/screens/ask-${colorScheme}.webp`,
      ]);
    });
  });

test("canary and pink are only where they may be", async ({ page }) => {
  await page.goto("/");
  const colours = async () => (await allFills(page)).map((used) => used.join());
  const at = (first: string, next: string) => [
    ...[first, next, "", ""],
    ...["pink", "", "", ""],
  ];
  expect(await colours()).toEqual(at("canary", ""));
  await approve(page);
  await save(page);
  // To the end and past every step that lights up on the way.
  await page.getByRole("contentinfo").scrollIntoViewIfNeeded();
  await expect.poll(colours).toEqual(at("pink", "pink"));
  const around = await page
    .locator("header, footer")
    .locator("*")
    .evaluateAll((all) =>
      all.map((el) => getComputedStyle(el).backgroundColor),
    );
  expect(around).not.toContain("rgb(255, 217, 74)");
  expect(around).not.toContain("rgb(249, 180, 194)");
});

test.describe("the life of a saved answer", () => {
  const pink = (page: Page, step: string) =>
    heading(page, step).evaluate(
      (el) =>
        getComputedStyle(el.closest("li") as Element).backgroundColor ===
        "rgb(249, 180, 194)",
    );

  test("lights up step by step, pink only while the answer is in use", async ({
    page,
  }) => {
    await page.goto("/");
    expect(await pink(page, "Saved")).toBe(false);
    for (const [step, lit] of [
      ["Saved", true],
      ["Used", true],
      ["Looked at again", false],
      ["Stopped", false],
    ] as const) {
      await heading(page, step).evaluate((el) =>
        el.scrollIntoView({ block: "center", behavior: "instant" }),
      );
      await expect.poll(() => pink(page, step), step).toBe(lit);
    }
    // Back up, so the steps below are dark again.
    await heading(page, "Saved").evaluate((el) =>
      el.scrollIntoView({ block: "end", behavior: "instant" }),
    );
    await inspect(page, "in the middle of the steps");
  });

  test("with reduced motion it is lit from the start", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await page.goto("/");
    expect(await pink(page, "Saved")).toBe(true);
    expect(await pink(page, "Used")).toBe(true);
  });
});

test.describe("signed in", () => {
  test.use({ storageState: ACCOUNT });

  test("someone signed in sees Open Shepley", async ({ page }) => {
    const asked: string[] = [];
    page.on("request", (r) => {
      if (r.url().includes("/api/")) asked.push(new URL(r.url()).pathname);
    });
    await page.goto("/");
    const open = page.getByRole("link", { name: "Open Shepley" });
    // In the header, after the demo and at the end, found out with one request.
    await expect(open).toHaveCount(3);
    await expect(button(page, "Open a guest shop")).toHaveCount(0);
    expect(asked).toEqual(["/api/auth/get-session"]);
    await open.last().click();
    await expect(page).toHaveURL(/\/asks$/);
  });
});

const captions = [
  "The sheep are the tickets. Moss gathers them without help.",
  "One stays apart, because the policy does not say where it belongs.",
  "Moss does not guess. It stops, sits down and looks at you.",
];
const sheepdog = (page: Page) =>
  page.getByRole("region", { name: "It works like a sheepdog" });
/** Pictures of Moss in this place, whether or not they can be seen. */
const moss = (place: Page | Locator) => place.locator('img[src*="/moss/"]');

/** Three pictures, each with its caption, and no moving scene. */
async function expectStills(page: Page) {
  const steps = sheepdog(page).getByRole("listitem");
  await expect(steps).toHaveText(captions);
  for (const [i, step] of (await steps.all()).entries()) {
    await step.scrollIntoViewIfNeeded();
    const still = step.locator(`img[src="/moss/still-${i + 1}.webp"]`);
    await expect(still).toBeInViewport();
    await expect(still).toHaveAttribute("alt", "");
    // Really loaded, and not only its place.
    await expect
      .poll(() => still.evaluate((el: HTMLImageElement) => el.naturalWidth))
      .toBe(960);
  }
  await expect(sheepdog(page).locator("canvas")).toBeHidden();
}

test.describe("the gather", () => {
  /** Counts the frames that the page asks for. */
  const countFrames = (page: Page) => {
    const asked = new Set<string>();
    page.on("request", (r) => {
      if (r.url().includes("/moss/gather-")) asked.add(r.url());
    });
    return asked;
  };
  const scene = (page: Page) => {
    const canvas = sheepdog(page).locator("canvas");
    return {
      canvas,
      /** Goes to where this part of the way through the scene is behind. */
      go: (part: number) =>
        canvas.evaluate((el, part) => {
          // The box that stays in the middle of the window, and the way it has.
          const held = el.parentElement as HTMLElement;
          const { top, height } = (
            held.parentElement as HTMLElement
          ).getBoundingClientRect();
          const start = top - (innerHeight - held.offsetHeight) / 2;
          scrollBy({
            top: start + (height - held.offsetHeight) * part,
            behavior: "instant",
          });
        }, part),
      /** NaN while nothing is drawn. */
      frame: async () =>
        Number.parseInt((await canvas.getAttribute("data-frame")) ?? "", 10),
      /** Which captions stand out, and which step back. */
      lit: () =>
        sheepdog(page)
          .getByRole("listitem")
          .evaluateAll((all) =>
            all.map(
              (el) =>
                getComputedStyle(el).color ===
                getComputedStyle(document.body).color,
            ),
          ),
      /** Whether the picture holds canary: a person is needed. */
      canary: () =>
        canvas.evaluate((el: HTMLCanvasElement) => {
          const { data } = (
            el.getContext("2d") as CanvasRenderingContext2D
          ).getImageData(0, 0, el.width, el.height);
          for (let i = 0; i < data.length; i += 4)
            if (
              data[i + 3] === 255 &&
              data[i] > 240 &&
              data[i + 1] > 200 &&
              data[i + 2] < 90
            )
              return true;
          return false;
        }),
    };
  };

  test("follows the scroll, and its last frame is the asking pose", async ({
    page,
  }) => {
    const asked = countFrames(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    const { canvas, go, frame, lit, canary } = scene(page);

    await go(0);
    await expect.poll(() => asked.size).toBe(60);
    await expect(canvas).toBeInViewport({ ratio: 1 });
    await expect(sheepdog(page).getByRole("listitem")).toHaveText(captions);
    await expect(moss(sheepdog(page)).first()).toBeHidden();
    await expect.poll(frame).toBe(0);
    await expect.poll(lit).toEqual([true, false, false]);
    expect(await canary()).toBe(false);

    let before = 0;
    for (const [part, step] of [
      [0.2, 0],
      [0.55, 1],
      [0.75, 2],
    ]) {
      await go(part);
      await expect.poll(frame).toBeGreaterThan(before);
      await expect.poll(lit).toEqual([0, 1, 2].map((i) => i === step));
      await expect(canvas).toBeInViewport({ ratio: 1 });
      expect(await canary()).toBe(false);
      before = await frame();
    }
    await go(1);
    await expect.poll(frame).toBe(59);
    await expect.poll(lit).toEqual([false, false, true]);
    await expect(canvas).toBeInViewport({ ratio: 1 });
    expect(await canary()).toBe(true);
    // And back, because the scroll moves it and not the time.
    await go(0.2);
    await expect.poll(frame).toBeLessThan(before);
    await inspect(page, "in the middle of the gather");
  });

  for (const [held, loaded] of [
    ["most frames", ["00", "32", "59"]],
    ["all but the last frame", ["59"]],
  ] as const)
    test(`shows no canary before the end while ${held} are still loading`, async ({
      page,
    }) => {
      await page.route("**/moss/gather-*", (route) => {
        // Never answered: the others go on loading.
        if (loaded.some((n) => route.request().url().endsWith(`-${n}.webp`)))
          return route.continue();
      });
      await page.setViewportSize({ width: 1280, height: 800 });
      // The page is not complete until its pictures are.
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const { go, frame, lit, canary } = scene(page);
      await go(1);
      await expect.poll(frame).toBe(59);
      expect(await canary()).toBe(true);
      // Where the caption still says that one stays apart, and just before the end.
      for (const [part, step] of [
        [0.659, 1],
        [0.8, 2],
      ]) {
        await go(part);
        await expect.poll(lit).toEqual([0, 1, 2].map((i) => i === step));
        await expect.poll(canary).toBe(false);
        expect(await frame()).toBe(loaded.length > 1 ? 32 : Number.NaN);
      }
      await go(1);
      await expect.poll(canary).toBe(true);
    });

  test("shows the right frame again after reduced motion was on for a while", async ({
    page,
  }) => {
    const asked = countFrames(page);
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    const { canvas, go, frame } = scene(page);
    await go(0.55);
    await expect.poll(() => asked.size).toBe(60);
    await page.waitForLoadState("networkidle");
    await expect.poll(frame).toBeGreaterThan(30);
    /** What a scroll event would draw, though nothing has moved. */
    const redrawn = async () => {
      await page.evaluate(async () => {
        dispatchEvent(new Event("scroll"));
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      });
      return frame();
    };
    const before = await frame();
    await page.emulateMedia({ reducedMotion: "reduce" });
    await expect(canvas).toBeHidden();
    expect(await redrawn()).toBe(before);

    // On to another place, 250 px into the scene that comes back.
    await canvas.evaluate((el) => {
      const all = el.parentElement?.parentElement as HTMLElement;
      const { top } = all.getBoundingClientRect();
      scrollBy({ top: top + 250, behavior: "instant" });
    });
    await page.emulateMedia({ reducedMotion: "no-preference" });
    await expect(canvas).toBeVisible();
    await page.evaluate(async () => {
      for (let i = 0; i < 3; i++) await new Promise(requestAnimationFrame);
    });
    const shown = await frame();
    expect(await redrawn()).toBe(shown);
    expect(shown).toBeGreaterThan(0);
    expect(shown).toBeLessThan(before);
  });

  test("loads no frame where nothing can be drawn", async ({ page }) => {
    const asked = countFrames(page);
    await page.addInitScript(() => {
      HTMLCanvasElement.prototype.getContext = () => null;
    });
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto("/");
    await expect(scene(page).canvas).toBeVisible();
    await scene(page).go(0.5);
    await page.waitForLoadState("networkidle");
    expect([...asked]).toEqual([]);
  });

  for (const [who, size, reducedMotion] of [
    ["on a phone", { width: 375, height: 700 }, "no-preference"],
    ["with reduced motion", { width: 1280, height: 800 }, "reduce"],
  ] as const)
    test(`${who} there are three stills and no frame is loaded`, async ({
      page,
    }) => {
      const asked = countFrames(page);
      await page.emulateMedia({ reducedMotion });
      await page.setViewportSize(size);
      await page.goto("/");
      await expectStills(page);
      await page.getByRole("contentinfo").scrollIntoViewIfNeeded();
      await page.waitForLoadState("networkidle");
      expect([...asked]).toEqual([]);
    });

  test("a window made wide enough gets the scene after all", async ({
    page,
  }) => {
    const asked = countFrames(page);
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto("/");
    await expectStills(page);
    expect(asked.size).toBe(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    const canvas = sheepdog(page).locator("canvas");
    await expect(canvas).toBeVisible();
    await expect(canvas).toHaveAttribute("data-frame", /^\d+$/);
  });
});

test.describe("Moss", () => {
  const pose = (place: Page | Locator, name: string) =>
    place.locator(`img[src="/moss/${name}.webp"]`);
  /** Where everything is that could move when a picture comes or goes. */
  const boxes = (page: Page) =>
    page
      .locator("main :is(h1, h2, h3, p, button, a, input)")
      .evaluateAll((all) =>
        all.map((el) => {
          const { x, y, width, height } = el.getBoundingClientRect();
          return [x, y + scrollY, width, height].map(Math.round).join(" ");
        }),
      );

  for (const [path, before] of [
    ["/", "done"],
    ["/sign-in", null],
  ] as const)
    test(`works while a shop is filling, on ${path}, and nothing moves`, async ({
      page,
    }) => {
      // Never answered: the shop goes on filling.
      await page.route("**/api/auth/guest", () => {});
      for (const width of [1280, 375]) {
        await page.setViewportSize({ width, height: 700 });
        await page.goto(path);
        // The front page has another button further up, and Moss at the top.
        const main = before
          ? page.getByRole("region", { name: "Run a shop yourself" })
          : page.getByRole("main");
        const open = main.getByRole("button", { name: "Open a guest shop" });
        // real-heights.tsx is through with a section when it takes its style back.
        // Going to the button waits for that: a jump by script in the instant a
        // section gets its height can end beside its place.
        await expect(
          page.locator('.offscreen-later:not([style=""])'),
        ).toHaveCount(0);
        await open.scrollIntoViewIfNeeded();
        await expect(pose(main, "working")).toBeHidden();
        if (before) await expect(pose(main, before)).toBeInViewport();
        await page.waitForLoadState("networkidle");
        const places = await boxes(page);

        await open.click();
        await expect(pose(main, "working")).toBeInViewport({ ratio: 1 });
        if (before) await expect(pose(main, before)).toBeHidden();
        expect(await boxes(page)).toEqual(places);
      }
      // The header has its own button, and no room for a dog.
      await expect(moss(page.getByRole("banner"))).toHaveCount(0);
    });

  test("is not on money buttons, errors, Security or logs", async ({
    page,
  }) => {
    await page.route("**/api/auth/guest", (route) =>
      route.fulfill({ status: 500, body: "{}" }),
    );
    for (const path of ["/", "/sign-in"]) {
      await page.goto(path);
      const main = page.getByRole("main");
      await main
        .getByRole("button", { name: "Open a guest shop" })
        .last()
        .click();
      const error = main.getByRole("alert");
      await expect(error).toHaveText("The shop didn't open. Try again.");
      await expect(moss(error)).toHaveCount(0);
      for (const name of ["done", "working"])
        for (const picture of await pose(main, name).all())
          await expect(picture).toBeHidden();
      await expect(moss(page.getByRole("button"))).toHaveCount(0);
    }
    await page.goto("/");
    await expect(moss(page).first()).toBeAttached();
    for (const place of [
      page.getByRole("region", { name: "What it never does alone" }),
      // The card with the money buttons. He sits beside it.
      first(page).locator("[data-part]").locator(".."),
      next(page),
    ]) {
      await expect(place).toHaveCount(1);
      await expect(moss(place)).toHaveCount(0);
    }

    // The empty Asks screen, when its sample case did not start.
    await withAsks(page, 0);
    await expect(pose(page, "resting")).toBeVisible();
    await page.route("**/asks**", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
    );
    await button(page, "Run a sample case").click();
    await expect(page.getByText(/^No reply came back/)).toBeVisible();
    await expect(pose(page, "resting")).toBeHidden();
    // It keeps its place.
    expect((await pose(page, "resting").boundingBox())?.width).toBe(176);
    await page.unroute("**/asks**");

    // An ask with its buttons, and the log of its case.
    await button(page, "Run a sample case").click();
    await expect(button(page, "Approve refund of $95.00").first()).toBeVisible({
      timeout: 30_000,
    });
    await expect(moss(page)).toHaveCount(0);
    await page.goto("/cases");
    await page.getByRole("link", { name: /Maya R\./ }).click();
    await expect(
      page.getByRole("list", { name: "What happened" }),
    ).toBeVisible();
    await expect(moss(page)).toHaveCount(0);
  });

  test("asks until someone has decided: content after a yes, back at work after a no", async ({
    page,
  }) => {
    await page.goto("/");
    const only = async (shown: string) => {
      for (const name of ["asking", "done", "working"])
        await expect(pose(first(page), name)).toBeVisible({
          visible: name === shown,
        });
      await expect(pose(first(page), shown)).toBeInViewport();
    };
    await only("asking");
    await button(page, "Decline").click();
    await only("asking");
    await button(page, "Decline").click();
    await only("working");
    await button(page, "Go back and approve").click();
    await button(page, "Approve refund of $95.00").click();
    await only("done");
    await button(page, "Save this answer").click();
    await expect(pose(first(page), "done")).toBeVisible();
  });

  test("rests when nothing is waiting, and is stuck where no page is", async ({
    page,
  }) => {
    await withAsks(page, 0);
    await expect(page.getByText("No asks yet.")).toBeVisible();
    await expect(pose(page, "resting")).toBeInViewport();
    await expect(moss(page)).toHaveCount(1);
    await page.goto("/nothing-here");
    await expect(heading(page, "Page not found")).toBeVisible();
    await expect(pose(page, "stuck")).toBeInViewport({ ratio: 1 });
    await expect(moss(page)).toHaveCount(1);
  });

  test("the pictures are kept for a day and need no policy", async ({
    request,
  }) => {
    for (const file of ["/moss/gather-00.webp", "/screens/home-light.webp"]) {
      const picture = await request.get(file);
      expect(picture.status()).toBe(200);
      const { "cache-control": keeps, ...headers } = picture.headers();
      expect(keeps).toBe("public, max-age=86400");
      expect(headers["content-type"]).toBe("image/webp");
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["content-security-policy"]).toBeUndefined();
    }
    // What is no picture is a page, and a page has the policy.
    for (const path of ["/moss", "/moss/nope", "/moss/a/b.webp"]) {
      const page = await request.get(path);
      expect(page.status(), path).toBe(404);
      const told = page.headers();
      expect(told["content-security-policy"], path).toContain("script-src");
      expect(told["cache-control"], path).not.toContain("max-age=86400");
    }
  });

  test("asks in the picture that a shared link shows", async ({
    page,
    request,
    baseURL,
  }) => {
    const told = (name: string) =>
      page.locator(`meta[property="${name}"], meta[name="${name}"]`);
    for (const path of [
      "/",
      "/results",
      "/case-study",
      "/pricing",
      "/about",
      "/contact",
      "/terms",
      "/refunds",
      "/privacy",
      "/sign-in",
    ]) {
      await page.goto(path);
      await expect(told("og:title")).toHaveAttribute(
        "content",
        await page.title(),
      );
      await expect(told("og:description")).toHaveAttribute(
        "content",
        (await told("description").getAttribute("content")) ?? "none",
      );
      await expect(told("og:image:alt")).toHaveAttribute("content", /Shepley/);
      await expect(told("og:image:width")).toHaveAttribute("content", "1200");
      await expect(told("og:image:height")).toHaveAttribute("content", "630");
      await expect(told("twitter:card")).toHaveAttribute(
        "content",
        "summary_large_image",
      );
      const url = (await told("og:image").getAttribute("content")) ?? "";
      expect(url.startsWith(`${baseURL}/`), url).toBe(true);
      const picture = await request.get(url);
      expect(picture.status()).toBe(200);
      expect(picture.headers()["content-type"]).toBe("image/png");
    }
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
  await first(page).getByText("What Shepley did").click();
  await first(page).getByText("Read what its agents found").click();
  await inspect(page, "saved");
});
