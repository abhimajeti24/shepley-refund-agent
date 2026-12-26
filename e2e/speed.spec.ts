import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";

// The front page on a mid-range phone on 4G, on the built site. What this
// cannot see: the way to the server, and a server that was asleep.

/** What a limit is over gets fixed in the page. The limit stays. */
const LIMIT = {
  paint: 2_000,
  jumps: 0.05,
  press: 200,
  scripts: 165_000,
  frames: 1_500_000,
};

test.use({
  viewport: { width: 412, height: 823 },
  deviceScaleFactor: 1.75,
  isMobile: true,
  hasTouch: true,
  // Recording a trace takes time from the very thing measured.
  trace: "off",
});
test.describe.configure({ timeout: 120_000 });

/** 4G and a processor four times slower, for this page from now on. */
async function slow(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", {
    offline: false,
    latency: 150,
    downloadThroughput: 1_600_000 / 8,
    uploadThroughput: 750_000 / 8,
  });
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  return cdp;
}

/** Returns a wait for half a second in which nothing is asked for or awaited. */
function watch(page: Page) {
  let open = 0;
  let last = 0;
  const done = (more: number) => () => {
    open += more;
    last = Date.now();
  };
  page.on("request", done(1));
  page.on("requestfinished", done(-1));
  page.on("requestfailed", done(-1));
  return async () => {
    last = Date.now();
    await expect
      .poll(() => open === 0 && Date.now() - last >= 500, {
        intervals: [100],
        timeout: 30_000,
      })
      .toBe(true);
  };
}

/** Opens the front page and makes sure that it is there: an error is fast too. */
async function open(page: Page) {
  const answer = await page.goto("/", { waitUntil: "networkidle" });
  expect(answer?.status()).toBe(200);
  await expect(
    page.getByRole("heading", { level: 1, name: "It asks once." }),
  ).toBeVisible();
}

/** Slow steps to the end, each waiting for what it set loading. */
async function scrollToEnd(page: Page, quiet: () => Promise<void>) {
  let end = false;
  while (!end) {
    await quiet();
    end = await page.evaluate(() => {
      scrollBy({ top: 300, behavior: "instant" });
      return innerHeight + scrollY >= document.documentElement.scrollHeight - 1;
    });
  }
  await quiet();
}

test("the largest paint is within 2.0 s", async ({ browser }) => {
  const loads: { ms: number; what: string }[] = [];
  for (let i = 0; i < 3; i++) {
    // A new context each time, so nothing is in its cache.
    const context = await browser.newContext();
    const page = await context.newPage();
    await slow(page);
    await open(page);
    loads.push(
      await page.evaluate(
        () =>
          new Promise<{ ms: number; what: string }>((found) =>
            new PerformanceObserver((list) => {
              const last = list.getEntries().at(-1) as PerformanceEntry & {
                element: Element | null;
              };
              found({
                ms: Math.round(last.startTime),
                what: last.element?.tagName ?? "gone",
              });
            }).observe({ type: "largest-contentful-paint", buffered: true }),
          ),
      ),
    );
    await context.close();
  }
  const median = loads.map((l) => l.ms).sort((a, b) => a - b)[1];
  console.log(
    `largest paint: ${median} ms, the median of ${loads.map((l) => `${l.ms} (${l.what})`).join(", ")}`,
  );
  expect(median).toBeLessThanOrEqual(LIMIT.paint);
});

test("nothing jumps", async ({ page }) => {
  await page.addInitScript(() => {
    const seen = window as { jumps?: { value: number; what: string }[] };
    seen.jumps = [];
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & {
        value: number;
        hadRecentInput: boolean;
        sources: { node: Node | null }[];
      })[])
        if (!e.hadRecentInput)
          seen.jumps?.push({
            value: e.value,
            what: e.sources
              .map((s) => s.node?.textContent?.trim().slice(0, 30))
              .join(" | "),
          });
    }).observe({ type: "layout-shift", buffered: true });
  });
  const quiet = watch(page);
  await slow(page);
  await open(page);
  await scrollToEnd(page, quiet);
  const jumps = await page.evaluate(
    () => (window as { jumps?: { value: number; what: string }[] }).jumps ?? [],
  );
  const sum = jumps.reduce((total, j) => total + j.value, 0);
  console.log(`layout shift: ${sum.toFixed(4)}`, jumps.length ? jumps : "");
  expect(sum).toBeLessThanOrEqual(LIMIT.jumps);
});

type Timed = {
  longest: number;
  /** The press itself has its entry. The finger going down has one of its own. */
  timed: boolean;
  moving?: Promise<unknown>;
};

test("an answer to a press takes at most 200 ms", async ({ page }) => {
  await page.addInitScript(() => {
    const seen = window as unknown as Timed;
    seen.longest = 0;
    seen.timed = false;
    new PerformanceObserver((list) => {
      for (const e of list.getEntries() as (PerformanceEntry & {
        interactionId?: number;
      })[])
        if (e.interactionId) {
          seen.longest = Math.max(seen.longest, e.duration);
          seen.timed ||= e.name === "click";
        }
    }).observe({
      type: "event",
      durationThreshold: 16,
      buffered: true,
    } as PerformanceObserverInit);
    const start = document.startViewTransition?.bind(document);
    if (start)
      document.startViewTransition = (update) => {
        const transition = start(update);
        seen.moving = transition.finished.catch(() => {});
        return transition;
      };
  });
  await slow(page);

  const presses: [string, number][] = [];
  /** Presses, and waits until the answer is on the screen. */
  const press = async (name: string, target: Locator) => {
    await target.click();
    const ms = await page.evaluate(async () => {
      const seen = window as unknown as Timed;
      await seen.moving;
      for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
      // The entry follows the picture it times. Under 16 ms there is none, so
      // the wait ends, long after any answer that is over the limit.
      const end = performance.now() + 2_000;
      while (!seen.timed && performance.now() < end)
        await new Promise((later) => setTimeout(later, 20));
      const { longest } = seen;
      seen.longest = 0;
      seen.timed = false;
      return longest;
    });
    presses.push([name, ms]);
  };
  const button = (name: string) =>
    press(name, page.getByRole("button", { name, exact: true }));
  await open(page);
  await press("the steps", page.getByText("What Shepley did, in 9 steps"));
  await button("Approve refund of $95.00");
  await button("Save this answer");

  await open(page);
  await button("Approve refund of $95.00");
  await button("Not this time");
  await button("Go back and save");
  await button("Save this answer");

  await open(page);
  await button("Decline");
  await button("Cancel");
  await button("Decline");
  await button("Decline");
  await press(
    "See the next case",
    page.getByRole("link", { name: "See the next case" }),
  );
  await button("Go back and approve");

  await page.goto("/results", { waitUntil: "networkidle" });
  const tickets = page.locator('details[name="ticket"]');
  await expect(tickets).toHaveCount(6);
  // The first is open from the start, so it is pressed last.
  for (const i of [1, 2, 3, 4, 5, 0])
    await press(`ticket ${i + 1}`, tickets.nth(i).locator("summary").first());

  const longest = Math.max(...presses.map(([, ms]) => ms));
  console.log(
    `longest press: ${longest} ms of ${presses.length} (${presses.map(([name, ms]) => `${name} ${ms}`).join(", ")})`,
  );
  // Nothing timed at all would mean the timing is broken.
  expect(longest).toBeGreaterThan(0);
  expect(longest).toBeLessThanOrEqual(LIMIT.press);
});

test("scripts stay within 165,000 bytes", async ({ page }) => {
  const quiet = watch(page);
  const cdp = await slow(page);
  const scripts = new Set<string>();
  let bytes = 0;
  let files = 0;
  cdp.on("Network.responseReceived", (e) => {
    if (e.type === "Script") scripts.add(e.requestId);
  });
  cdp.on("Network.loadingFinished", (e) => {
    if (!scripts.has(e.requestId)) return;
    bytes += e.encodedDataLength;
    files++;
  });
  await open(page);
  await scrollToEnd(page, quiet);
  console.log(
    `scripts: ${bytes} bytes compressed in ${files} files, ${LIMIT.scripts - bytes} left`,
  );
  expect(bytes).toBeGreaterThan(0);
  expect(bytes).toBeLessThanOrEqual(LIMIT.scripts);
});

test.describe("in a wide window", () => {
  test.use({
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    isMobile: false,
    hasTouch: false,
  });

  test("no frame of the gather is asked for before it is near, and all are at most 1,500,000 bytes", async ({
    page,
  }) => {
    // Low, so that the page begins far from the scene.
    await page.setViewportSize({ width: 1280, height: 500 });
    const quiet = watch(page);
    const cdp = await slow(page);
    const frames = new Set<string>();
    let bytes = 0;
    cdp.on("Network.requestWillBeSent", (e) => {
      if (e.request.url.includes("/moss/gather-")) frames.add(e.requestId);
    });
    cdp.on("Network.loadingFinished", (e) => {
      if (frames.has(e.requestId)) bytes += e.encodedDataLength;
    });
    await open(page);
    await quiet();
    /** How far below the window the scene begins, in windows. */
    const away = () =>
      page
        .getByRole("region", { name: "It works like a sheepdog" })
        .evaluate(
          (el) =>
            (el.lastElementChild as Element).getBoundingClientRect().top /
              innerHeight -
            1,
        );
    // Down in small steps, to the last place from which it is not near.
    let steps = 0;
    for (; (await away()) > 1.1; steps++) {
      expect(frames.size).toBe(0);
      await page.evaluate(() => scrollBy({ top: 50, behavior: "instant" }));
      await quiet();
    }
    expect(steps).toBeGreaterThan(0);
    await scrollToEnd(page, quiet);
    console.log(`frames: ${bytes} bytes in ${frames.size}`);
    expect(frames.size).toBe(60);
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThanOrEqual(LIMIT.frames);
  });

  test("where the gather is near from the start, the page is painted before it asks for a frame", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 1600 });
    const quiet = watch(page);
    await slow(page);
    await open(page);
    await quiet();
    const { painted, asked } = await page.evaluate(() => ({
      painted: performance.getEntriesByName("first-contentful-paint")[0]
        .startTime,
      asked: performance
        .getEntriesByType("resource")
        .filter((e) => e.name.includes("/moss/gather-"))
        .map((e) => e.startTime),
    }));
    expect(asked).toHaveLength(60);
    expect(Math.min(...asked)).toBeGreaterThan(painted);
  });
});
