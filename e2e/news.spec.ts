import type { Page } from "@playwright/test";
import { expect, test, withAsks } from "./fixtures";

// Makes its own shop and plays a sample case through it.
test.describe.configure({ timeout: 120_000 });

const s = 1_000;
const min = 60 * s;

/**
 * Opens a page whose clock moves only when told to. Gives a check of how often
 * the page asks for news while something happens.
 */
async function watch(page: Page, path: string) {
  let asked = 0;
  page.on("request", (r) => {
    const { rsc, "next-router-prefetch": ahead } = r.headers();
    // After news, Next.js loads the links ahead again. Those are not counted.
    if (rsc && !ahead && new URL(r.url()).pathname === path) asked++;
  });
  await page.goto(path);
  await page.waitForLoadState("networkidle");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  return async (
    why: string,
    times: number,
    during: () => Promise<unknown>,
    ms = 0,
  ) => {
    asked = 0;
    await during();
    await page.clock.runFor(ms);
    await expect.poll(() => asked, { message: `${path}: ${why}` }).toBe(times);
    // One too many would be on its way by now. This is real time.
    await page.waitForTimeout(200);
    expect(asked, `${path}: ${why}`).toBe(times);
  };
}

/** What a browser says when a person leaves the tab, and when they return. */
const turn = (page: Page, state: "hidden" | "visible") =>
  page.evaluate((state) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, state);

test("a page asks for news fast, then slowly, then not at all, until someone is there again", async ({
  page,
  context,
}) => {
  await page.clock.install();
  await withAsks(page);
  await expect(page.getByText("Checked just now.")).toBeVisible();
  // Held at its action, the case keeps running for as long as this takes.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(
    page.getByRole("button", { name: "Runs stopped. Resume" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Approve refund of $95.00" }).click();
  await page.getByRole("button", { name: "Just this once" }).click();
  await expect(page.getByText("Checked just now.")).toBeVisible();
  await page.goto("/cases");
  const running = await page
    .getByRole("link", { name: /Maya R\./ })
    .getAttribute("href");

  const later = (ms: number) => () => page.clock.fastForward(ms);
  const nothing = async () => {};
  // What a tap on plain text is in Safari on a phone: no click comes after it.
  const press = () =>
    page.getByRole("heading", { level: 1 }).dispatchEvent("pointerup");
  const online = (is: boolean) => async () => {
    await context.setOffline(!is);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(is);
  };
  for (const [path, every] of [
    ["/asks", 3 * s],
    [running as string, 2 * s],
  ] as const) {
    await page.clock.resume();
    const asks = await watch(page, path);
    const checked = page.getByText(/^Checked /);
    await asks("fast", 4, nothing, 4 * every);
    // Nobody touches anything. A jump fires what is due once.
    await asks("two minutes on", 1, later(2 * min));
    await asks("slow", 0, nothing, 29 * s);
    await asks("slow, twice a minute", 2, nothing, 60 * s);
    if (path === "/asks") await expect(checked).toHaveText("Checked just now.");

    await asks("fifteen minutes on", 0, later(12 * min));
    await asks("stopped", 0, nothing, 5 * min);
    if (path === "/asks") {
      await expect(checked).toHaveText(
        /^Checked \d+ min ago\. Press anywhere to check again\.$/,
      );
    } else
      await expect(
        page.getByText(
          "Running. This page updates by itself while you use it.",
        ),
      ).toBeVisible();

    await asks("a key after it stopped", 1, () => page.keyboard.press("Shift"));
    if (path === "/asks") await expect(checked).toHaveText("Checked just now.");
    await asks("fast again", 2, nothing, 2 * every);
    await asks("a press while it is fast", 0, press);
    await asks("slow again", 1, later(3 * min));
    await asks("a press while it is slow", 1, press);
    await asks("and fast after it", 1, nothing, every);

    await asks("hidden", 0, () => turn(page, "hidden"), min);
    await asks("seen again", 1, () => turn(page, "visible"));
    await asks("offline", 0, online(false), min);
    await asks("online again", 1, online(true), every);
  }
});
