import AxeBuilder from "@axe-core/playwright";
import { expect, type Page } from "@playwright/test";

/** No serious axe findings, and nothing wider than the window on a small phone. */
export async function inspect(page: Page, screen: string) {
  // After a link the title comes a moment later than the page.
  await expect(page).toHaveTitle(/./);
  // The front page leaves out what is far off the screen. Colours there do not
  // finish fading, and axe cannot judge all of them, so here nothing is left out.
  await page.evaluate(() => {
    const all = new CSSStyleSheet();
    all.replaceSync(
      ".offscreen-later { content-visibility: visible !important }",
    );
    document.adoptedStyleSheets.push(all);
  });
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    // Colours fade when the theme changes. Measure them once they have arrived.
    // What is tied to the scroll position never finishes by itself.
    // A page that is drawn again can break one off and start another.
    await page.evaluate(async () => {
      const running = () =>
        document
          .getAnimations()
          .filter(
            (a) =>
              a.timeline === document.timeline && a.playState === "running",
          );
      while (running().length)
        await Promise.allSettled(running().map((a) => a.finished));
    });
    const { violations } = await new AxeBuilder({ page }).analyze();
    const found = violations
      .filter((v) => v.impact === "serious" || v.impact === "critical")
      .map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(", ")}`);
    expect(found, `${screen}, ${colorScheme}`).toEqual([]);
  }
  const before = page.viewportSize();
  await page.setViewportSize({ width: 375, height: 700 });
  const extra = await page.evaluate(
    () =>
      document.documentElement.scrollWidth -
      document.documentElement.clientWidth,
  );
  expect(extra, `${screen} at 375 px`).toBe(0);
  // WCAG asks for 24 px. This product promises 44.
  const small = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "main button, main input, nav a",
      ),
    ]
      // A checkbox is pressed anywhere on its label.
      .map((el) =>
        el.matches("[type=checkbox]") ? (el.closest("label") ?? el) : el,
      )
      .filter((el) => el.offsetHeight > 0 && el.offsetHeight < 44)
      .map((el) => `${el.innerText || el.id}: ${el.offsetHeight}`),
  );
  expect(small, `${screen}: targets under 44 px`).toEqual([]);
  if (before) await page.setViewportSize(before);
}
