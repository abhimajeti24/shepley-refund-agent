import type { Locator, Page } from "@playwright/test";
import { caseExamples, docsPages } from "../src/site/docs";
import { expect, test } from "./fixtures";
import { inspect } from "./inspect";

const main = (page: Page) => page.getByRole("main");
const docs = (page: Page) => page.getByRole("navigation", { name: "Docs" });
const boxes = (page: Page) => main(page).locator("section[tabindex]");
const shown = (page: Page, name: string) =>
  main(page).getByRole("region", { name, exact: true }).locator("pre");

async function guestShop(page: Page) {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Open a guest shop" }).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
}

/** Sends what a curl on the page says, as a shell would with these variables. */
async function run(curl: Locator, variables: Record<string, string>) {
  const text = await curl.innerText();
  const [command, body] = text.split(" -d '");
  const filled = command.replace(/\$(\w+)/g, (_, name) => {
    if (!(name in variables)) throw new Error(`no value for $${name}`);
    return variables[name];
  });
  const url = filled.match(/^curl "?(https?:[^\s"]+)/)?.[1];
  if (!url) throw new Error("no address in the example");
  // Every line but the last goes on, or a shell would stop there.
  const lines = command.trimEnd().split("\n");
  expect(lines.filter((line) => line && !line.endsWith("\\"))).toHaveLength(
    body === undefined ? 1 : 0,
  );
  // Node's own fetch, not a browser's: it sends nothing that is not asked for.
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers: [...filled.matchAll(/-H "([^:]+): ([^"]*)"/g)].map(
      ([, name, value]): [string, string] => [name, value],
    ),
    body: body?.replace(/'\s*$/, ""),
  });
  return { status: res.status, json: await res.json() };
}

test("the examples do what the page says they do", async ({ page }) => {
  test.setTimeout(120_000);
  await guestShop(page);
  await page.goto("/keys");
  await main(page).getByRole("textbox", { name: "Name" }).fill("Help desk");
  await main(page).getByRole("button", { name: "Make a key" }).click();
  const SHEPLEY_KEY = await main(page)
    .getByRole("textbox", { name: /^Key “/ })
    .inputValue();

  await page.goto("/docs/api");
  const sent = await run(shown(page, "Sending a ticket"), { SHEPLEY_KEY });
  expect(sent.status).toBe(201);
  const { id } = sent.json as { id: string };
  const read = async () => {
    const got = await run(shown(page, "Reading a case"), {
      SHEPLEY_KEY,
      CASE_ID: id,
    });
    expect(got.status).toBe(200);
    return got.json;
  };
  const now = {
    id,
    openedAt: expect.any(String),
    url: `http://localhost:3100/cases/${id}`,
  };
  // The examples on the page are what the site answers, but for what is new
  // each time.
  await expect.poll(read, { timeout: 30_000 }).toEqual({
    ...caseExamples.waiting,
    ...now,
    question: { ...caseExamples.waiting.question, askedAt: expect.any(String) },
  });
  // Sent again, it is the same case.
  const again = await run(shown(page, "Sending a ticket"), { SHEPLEY_KEY });
  expect(again).toMatchObject({ status: 201, json: { id } });

  await page.goto("/asks");
  await page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: "Priya N." })
    .click();
  const ask = page.getByRole("article");
  // The first ask is on screen already. A press before the link has opened it
  // anew would be lost.
  await expect(ask.getByRole("heading", { level: 1 })).toBeFocused();
  const field = (name: string) => ask.getByLabel(name, { exact: true });
  await ask.getByRole("button", { name: "Finish it yourself" }).click();
  await field("Action").selectOption("Refund");
  await field("Order").selectOption(
    String(caseExamples.closed.action?.orderNumber),
  );
  await field("Beck 2 tent").selectOption("1");
  await field("Reply").fill(caseExamples.closed.reply as string);
  await ask
    .getByRole("button", { name: /^Approve refund of \$84\.00/ })
    .click();
  await expect(page.getByText(/^Refunding \$84\.00 in \d s$/)).toBeVisible();
  await page.goto("/docs/api");
  await expect
    .poll(read, { timeout: 30_000 })
    .toEqual({ ...caseExamples.closed, ...now });
});

for (const { href, title } of docsPages)
  test(`${href} in both themes, on a small phone and by keyboard`, async ({
    page,
  }) => {
    await page.goto(href);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(title);
    await expect(page).toHaveTitle(
      href === "/docs" ? /^Docs/ : new RegExp(`^${title}`),
    );
    await inspect(page, href);

    // From the top with Tab alone: the pages, this page's headings and every
    // box that scrolls. Focus is always on something that can be seen.
    const headings = docs(page).locator("ul ul a");
    await expect(headings).not.toHaveCount(0);
    const wanted =
      docsPages.length + (await headings.count()) + (await boxes(page).count());
    await page.evaluate(() => {
      document.body.tabIndex = -1;
      document.body.focus();
    });
    let reached = 0;
    for (let i = 0; i < 120 && reached < wanted; i++) {
      await page.keyboard.press("Tab");
      const on = page.locator(":focus");
      await expect(on).toBeInViewport();
      if (
        await on.evaluate((el) =>
          el.matches("nav[aria-label=Docs] a, main section[tabindex]"),
        )
      )
        reached++;
    }
    expect(reached).toBe(wanted);

    // A heading in the list leads to that heading, not under anything.
    const last = headings.last();
    await last.focus();
    await page.keyboard.press("Enter");
    await expect(
      main(page).getByRole("heading", {
        level: 2,
        name: await last.innerText(),
        exact: true,
      }),
    ).toBeInViewport();
  });

test("on a phone the header is one row with a menu, and code scrolls in its own box", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.goto("/docs/api");
  // The links of the page's own list wrap, so that all of them are there.
  for (const { name } of docsPages)
    await expect(
      docs(page).getByRole("link", { name, exact: true }),
    ).toBeInViewport();
  await expect(docs(page).locator("ul ul")).toBeHidden();

  const box = main(page).getByRole("region", { name: "Sending a ticket" });
  await box.focus();
  await expect(box).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await expect
    .poll(() => box.evaluate((el) => el.scrollLeft))
    .toBeGreaterThan(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
  // The tables fit as they are.
  for (const table of await page.getByRole("table").all())
    expect(await table.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
      true,
    );

  // One row, and the links are behind a button.
  const banner = page.getByRole("banner");
  const height = () =>
    banner.evaluate((el) => el.getBoundingClientRect().height);
  const before = await height();
  expect(before).toBeLessThan(70);
  const links = banner
    .getByRole("navigation", { name: "Site" })
    .getByRole("link");
  await expect(links).toHaveCount(0);
  const menu = banner.getByRole("button", { name: "Menu" });
  await menu.click();
  await expect(links).toHaveText(["Results", "Docs", "Security", "GitHub"]);
  await expect(
    banner.getByRole("button", { name: "Open a guest shop" }),
  ).toBeInViewport({ ratio: 1 });
  expect(await height()).toBe(before);
  await inspect(page, "the menu on a phone");
  // By keyboard too, and a page that it leads to has it closed.
  await page.keyboard.press("Escape");
  await expect(links).toHaveCount(0);
  await expect(menu).toBeFocused();
  await page.keyboard.press("Enter");
  await links.filter({ hasText: "Security" }).click();
  await expect(page).toHaveURL("/docs/security");
  await expect(links).toHaveCount(0);

  await guestShop(page);
  await page.goto("/docs");
  await menu.click();
  await expect(
    banner.getByRole("link", { name: "Open Shepley" }),
  ).toBeVisible();
  expect(await height()).toBe(before);
});

test("an address or a method that does not exist gets no code, as the page says", async ({
  request,
}) => {
  for (const [path, status] of [
    ["/api/v1/tickets", 405],
    ["/api/v1/orders", 404],
  ] as const) {
    const got = await request.get(path);
    expect(got.status()).toBe(status);
    expect(await got.text()).not.toContain('{"error"');
  }
});
