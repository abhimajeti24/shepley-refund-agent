import type { Browser, Page } from "@playwright/test";
import {
  ACCOUNT,
  askForLink,
  colleague,
  expect,
  followLink,
  linkFor,
  nameWorkspace,
  setRole,
  signedInADayAgo,
  signInAsNewPerson,
  test,
  withAsks,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test changes the settings of its own shop.
test.describe.configure({ timeout: 120_000 });

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
const amount = (page: Page, name: string) =>
  main(page).getByRole("textbox", { name, exact: true });
const alwaysAsk = (page: Page, name: string) =>
  main(page).getByRole("checkbox", { name: `Always ask ${name}`, exact: true });
/** The versions a shop saved, newest first. */
const versions = (page: Page) =>
  main(page)
    .getByRole("region", { name: "Earlier versions" })
    .getByRole("listitem")
    .filter({ has: page.getByRole("heading") });
const SAVED =
  /^Version \d+ is saved\. It holds from now on, for open cases too\.$/;
const CHANGED = "The limits changed since you opened this page.";
const COUNTS_MONEY =
  "Counts money. Replacements and return labels add nothing to it.";

async function newShop(page: Page) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  return email;
}
async function save(page: Page) {
  await button(page, "Save limits").click();
  await expect(main(page).getByText(SAVED)).toBeVisible();
}
/** Counts what the page asks of the server by itself or at a press. */
function countSent(page: Page) {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) sent.push(r.url());
  });
  return sent;
}

test("an admin lowers the refund limit, and the next case stops at it", async ({
  page,
}) => {
  await newShop(page);
  const menu = page.getByRole("navigation", { name: "Main" });
  await menu.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/account$/);
  const settings = page.getByRole("navigation", { name: "Settings" });
  await expect(settings.getByRole("link", { name: "Account" })).toHaveAttribute(
    "aria-current",
    "page",
  );
  await settings.getByRole("link", { name: "Limits" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Limits");
  for (const link of [
    menu.getByRole("link", { name: "Settings" }),
    settings.getByRole("link", { name: "Limits" }),
  ])
    await expect(link).toHaveAttribute("aria-current", "page");
  await expect(main(page)).toContainText(
    "What Shepley may do alone. Above these amounts, a person decides.",
  );
  await expect(main(page)).toContainText("A saved answer never lifts a limit.");
  await expect(main(page)).toContainText(
    "Once this much has, a person decides, whatever the amount. Return labels still go out, unless Always ask is on for them.",
  );
  await expect(
    amount(page, "The whole shop in a day"),
  ).toHaveAccessibleDescription(`In US dollars. ${COUNTS_MONEY}`);
  await expect(
    main(page).getByText(
      "None yet. These are the limits every shop starts with.",
    ),
  ).toBeVisible();

  await expect(amount(page, "Refund")).toHaveValue("100");
  await amount(page, "Refund").fill("50");
  await expect(
    main(page).getByText("There are no drafts to compare with yet."),
  ).toBeVisible();
  await save(page);
  await expect(versions(page)).toHaveCount(1);
  await expect(versions(page)).toContainText("Version 1, in use");
  await expect(versions(page)).toContainText("Refund: $100 to $50");
  await expect(versions(page)).toContainText(/You, \d/);
  await inspect(page, "limits just saved");

  await page.goto("/asks");
  await button(page, "Run a sample case").click();
  await expect(
    main(page).getByText("$95.00 is above the $50.00 limit for refunds."),
  ).toBeVisible({ timeout: 30_000 });

  // The draft that just stopped is one to compare with.
  await page.goto("/limits");
  await expect(amount(page, "Refund")).toHaveValue("50");
  await amount(page, "Refund").fill("95");
  await expect(
    main(page).getByText(
      "In the last 90 days, 0 more drafts would have stopped at a limit, and 1 fewer.",
    ),
  ).toBeVisible();
  await alwaysAsk(page, "Refund").check();
  await expect(
    main(page).getByText(
      "In the last 90 days, 0 more drafts would have stopped at a limit, and 0 fewer.",
    ),
  ).toBeVisible();
  await alwaysAsk(page, "Return labels").check();
  await save(page);
  await expect(versions(page)).toHaveCount(2);
  await expect(versions(page).first()).toContainText(
    "Refund: $50 to $95Refund: always askReturn labels: always ask",
  );
  await expect(alwaysAsk(page, "Refund")).toBeChecked();
});

test("an odd amount is refused beside its field, and nothing is sent", async ({
  page,
}) => {
  await newShop(page);
  await page.goto("/limits");
  const sent = countSent(page);
  const refund = amount(page, "Refund");
  // Before Save is pressed, a line below the fields names them.
  await refund.fill("100,50");
  await amount(page, "The whole shop in a day").fill("");
  await expect(
    main(page).getByText(
      "Fix Refund and The whole shop to see what this would have meant.",
    ),
  ).toBeVisible();
  await amount(page, "The whole shop in a day").fill("500");
  for (const text of ["100,50", "1e3", "-5", "", "42.505", "10,001"]) {
    await refund.fill(text);
    await button(page, "Save limits").click();
    await expect(refund, text).toBeFocused();
    await expect(refund, text).toHaveAttribute("aria-invalid", "true");
    await expect(refund, text).toHaveAccessibleDescription(
      "In US dollars. Use an amount like 42.50, up to $10,000.",
    );
    await expect(refund, text).toHaveValue(text);
  }
  const customer = amount(page, "One customer actions in 90 days");
  const shop = amount(page, "The whole shop in a day");
  await customer.fill("2.5");
  await shop.fill("100,001");
  await inspect(page, "limits with three problems");
  await button(page, "Save limits").click();
  await expect(refund).toBeFocused();
  await refund.fill("$1,000");
  await button(page, "Save limits").click();
  await expect(customer).toBeFocused();
  await expect(customer).toHaveAccessibleDescription(
    "Use a whole number from 0 to 100.",
  );
  await customer.fill("5");
  await button(page, "Save limits").click();
  await expect(shop).toBeFocused();
  await expect(shop).toHaveAccessibleDescription(
    `In US dollars. ${COUNTS_MONEY} Use an amount like 42.50, up to $100,000.`,
  );
  // Far past the wait before a preview.
  await page.waitForTimeout(1_000);
  expect(sent).toEqual([]);

  await shop.fill(" 750.50 ");
  await save(page);
  await expect(versions(page)).toContainText(
    "Refund: $100 to $1,000Actions for one customer in 90 days: 3 to 5Total for one day: $500 to $750.50",
  );
  await expect(refund).toHaveValue("1,000");
  await expect(shop).toHaveValue("750.50");
});

test.describe("a press counts, though it is what leaves a wrong field", () => {
  // Tall enough not to scroll: the browser cannot hold the page in its place.
  test.use({ hasTouch: true, viewport: { width: 1280, height: 1800 } });
  for (const how of ["click", "tap"] as const)
    test(`by ${how}`, async ({ page }) => {
      await newShop(page);
      await page.goto("/limits");
      const wrong = async (name: string) => {
        await page.reload();
        await amount(page, name).fill("100,50");
      };
      await wrong("Refund");
      await alwaysAsk(page, "Store credit")[how]();
      await expect(alwaysAsk(page, "Store credit")).toBeChecked();
      await wrong("Refund");
      await alwaysAsk(page, "Return labels")[how]();
      await expect(alwaysAsk(page, "Return labels")).toBeChecked();
      await wrong("Refund");
      await amount(page, "Store credit")[how]();
      await expect(amount(page, "Store credit")).toBeFocused();
      await wrong("Refund");
      await button(page, "Save limits")[how]();
      await expect(amount(page, "Refund")).toBeFocused();
      await expect(amount(page, "Refund")).toHaveAccessibleDescription(
        "In US dollars. Use an amount like 42.50, up to $10,000.",
      );
    });
});

test("a save by someone else is told, however this page came to hear of it", async ({
  page,
  browser,
}) => {
  const other = await colleague(browser, await newShop(page), "admin");
  await page.goto("/limits");
  await amount(page, "Refund").fill("80");
  await other.goto("/limits");
  await amount(other, "Refund").fill("50");
  await save(other);

  // The header's button brings the whole page up to date.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  const said = main(page).getByRole("alert");
  await expect(said).toContainText(CHANGED);
  await expect(said.getByRole("listitem")).toHaveText(["Refund: $100 to $50"]);
  await expect(amount(page, "Refund")).toHaveValue("80");
  // Not read yet when the next one comes: both are told.
  await amount(other, "Store credit").fill("20");
  await save(other);
  await page.getByRole("button", { name: "Runs stopped. Resume" }).click();
  await expect(said.getByRole("listitem")).toHaveText([
    "Refund: $100 to $50",
    "Store credit: $30 to $20",
  ]);
  // The first press only leads there.
  await button(page, "Save limits").click();
  await expect(said).toBeFocused();
  await save(page);
  await expect(said).toHaveCount(0);
  await expect(versions(page).first()).toContainText(
    /^Version 3, in useRefund: \$50 to \$80You/,
  );
  await other.context().close();
});

test.describe("on a low window, a save by someone else is seen before it can be undone", () => {
  test.use({ viewport: { width: 1280, height: 720 } });
  /** This admin has typed 80, and another one has saved 50. */
  async function both(page: Page, browser: Browser) {
    const other = await colleague(browser, await newShop(page), "admin");
    await page.goto("/limits");
    await amount(page, "Refund").fill("80");
    await other.goto("/limits");
    await amount(other, "Refund").fill("50");
    await save(other);
    return other;
  }
  /** What the other one saved still holds, well after the last press. */
  async function holds(page: Page, other: Page) {
    await page.waitForTimeout(1_500);
    await other.reload();
    await expect(amount(other, "Refund")).toHaveValue("50");
    await other.context().close();
    const said = main(page).getByRole("alert");
    await expect(said).toBeFocused();
    await expect(said).toBeInViewport({ ratio: 1 });
    await expect(said).toContainText("Refund: $100 to $50");
    await expect(said).toContainText(
      "Your changes are not saved. Save again to keep them.",
    );
    await expect(button(page, "Save limits")).toBeInViewport({ ratio: 1 });
    // Meant this time.
    await save(page);
    await expect(versions(page).first()).toContainText(
      /^Version 2, in useRefund: \$50 to \$80You/,
    );
  }

  test("Enter twice", async ({ page, browser }) => {
    const other = await both(page, browser);
    await amount(page, "Refund").press("Enter");
    await expect(main(page).getByRole("alert")).toContainText(CHANGED);
    await page.keyboard.press("Enter");
    await holds(page, other);
  });

  test("Stop all runs, then Enter", async ({ page, browser }) => {
    const other = await both(page, browser);
    await page.getByRole("button", { name: "Stop all runs" }).click();
    const said = main(page).getByRole("alert");
    await expect(said).toContainText(CHANGED);
    // Into view, and nobody is taken away from what they were doing.
    await expect(said).toBeInViewport({ ratio: 1 });
    await expect(said).not.toBeFocused();
    await amount(page, "Refund").press("Enter");
    await holds(page, other);
  });
});

test("what someone else changed stays on the screen until a save goes through", async ({
  page,
  browser,
}) => {
  const email = await newShop(page);
  const other = await colleague(browser, email, "admin");
  await page.goto("/limits");
  await other.goto("/limits");
  await amount(other, "Refund").fill("50");
  await save(other);
  await other.context().close();
  await page.getByRole("button", { name: "Stop all runs" }).click();
  const said = main(page).getByRole("alert");
  const list = said.getByRole("listitem");
  await expect(list).toHaveText(["Refund: $100 to $50"]);

  await amount(page, "Refund").fill("100,50");
  await button(page, "Save limits").click();
  await expect(amount(page, "Refund")).toBeFocused();
  await expect(list).toHaveText(["Refund: $100 to $50"]);

  await signedInADayAgo(email);
  await amount(page, "Refund").fill("80");
  await expect(said).toContainText(OLD);
  await button(page, "Save limits").click();
  await button(page, "Save limits").click();
  await expect(said).toContainText(OLD);
  await expect(said).toBeFocused();
  await expect(list).toHaveText(["Refund: $100 to $50"]);

  await page.route("**/limits", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await button(page, "Save limits").click();
  await expect(said).toContainText("No reply came back");
  await expect(list).toHaveText(["Refund: $100 to $50"]);
  // They may be saved after all.
  await expect(said).not.toContainText("Your changes are not saved.");
});

test("a form of one shop saves nothing in another", async ({ page }) => {
  await newShop(page);
  await page.goto("/limits");
  // Someone else's shop, in the same browser. Both have saved nothing yet.
  await page.context().clearCookies();
  const tab = await page.context().newPage();
  await newShop(tab);
  await tab.goto("/limits");

  const said = main(page).getByRole("alert");
  const ELSEWHERE =
    "You are signed in to another workspace now. Reload the page to see its limits.";
  await amount(page, "Refund").fill("50");
  // Said at the first change, by what counts the drafts.
  await expect(said).toHaveText(ELSEWHERE);
  await button(page, "Save limits").click();
  await expect(said).toBeFocused();
  await expect(said).toHaveText(ELSEWHERE);
  // Up to date, the page is the other shop's, and so is its form.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(said).toHaveCount(0);
  await expect(amount(page, "Refund")).toHaveValue("100");
  await tab.reload();
  await expect(amount(tab, "Refund")).toHaveValue("100");
  await expect(versions(tab)).toHaveCount(0);
});

test("the preview is asked for again once others changed the limits", async ({
  page,
  browser,
}) => {
  // One draft, a refund of $95.
  const other = await colleague(browser, await withAsks(page), "admin");
  await page.goto("/limits");
  await other.goto("/limits");
  const preview = (more: string) =>
    main(page).getByText(
      `In the last 90 days, ${more} would have stopped at a limit, and 0 fewer.`,
    );
  await amount(page, "Refund").fill("50");
  await expect(preview("1 more draft")).toBeVisible();
  await amount(other, "Refund").fill("60");
  await save(other);
  await button(page, "Save limits").click();
  await expect(main(page).getByRole("alert")).toContainText(CHANGED);
  await expect(preview("0 more drafts")).toBeVisible();
  await other.context().close();
});

test("a second tab is told that the limits changed, shows them, and keeps what was typed", async ({
  page,
}) => {
  await newShop(page);
  await page.goto("/limits");
  const other = await page.context().newPage();
  await other.goto("/limits");
  await amount(other, "Store credit").fill("20");
  await amount(other, "Replacement").fill("90");

  await amount(page, "Refund").fill("50");
  await amount(page, "Replacement").fill("80");
  await alwaysAsk(page, "Return labels").check();
  await save(page);

  await button(other, "Save limits").click();
  const said = main(other).getByRole("alert");
  await expect(said).toContainText(CHANGED);
  await expect(said.getByRole("listitem")).toHaveText([
    "Refund: $100 to $50",
    "Replacement: $150 to $80",
    "Return labels: always ask",
  ]);
  await expect(versions(other)).toHaveCount(1);
  // What nobody touched here is the new one, or the next save would undo it.
  await expect(amount(other, "Refund")).toHaveValue("50");
  await expect(alwaysAsk(other, "Return labels")).toBeChecked();
  await expect(amount(other, "Store credit")).toHaveValue("20");
  await expect(amount(other, "Replacement")).toHaveValue("90");
  await inspect(other, "limits someone else changed");
  await save(other);
  await expect(versions(other).first()).toContainText(
    /^Version 2, in useStore credit: \$30 to \$20Replacement: \$80 to \$90You/,
  );

  // Nothing new to save, and a reply that is lost.
  await button(other, "Save limits").click();
  await expect(said).toHaveText("Nothing was changed, so nothing was saved.");
  await amount(other, "Refund").fill("60");
  await other.route("**/limits", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.abort();
  });
  await button(other, "Save limits").click();
  await expect(said).toHaveText(
    "No reply came back, so this may or may not have gone through. Reload the page to see.",
  );
  await expect(amount(other, "Refund")).toHaveValue("60");
});

/** Makes each reply to this page come two seconds late. */
const slowly = (page: Page) =>
  page.route("**/limits", async (route) => {
    if (route.request().method() === "POST")
      await new Promise((done) => setTimeout(done, 2_000));
    await route.fallback();
  });

test("a save is told, though another field was changed since the press", async ({
  page,
}) => {
  await newShop(page);
  await page.goto("/limits");
  await slowly(page);
  await amount(page, "Refund").fill("50");
  await button(page, "Save limits").click();
  await amount(page, "Store credit").fill("20");
  await expect(main(page).getByText(SAVED)).toBeVisible();
  await expect(amount(page, "Store credit")).toHaveValue("20");
});

test("what is changed while a save is under way stays, back to the old values too", async ({
  page,
}) => {
  await newShop(page);
  await page.goto("/limits");
  await slowly(page);
  await amount(page, "Refund").fill("50");
  await amount(page, "Replacement").fill("90.0");
  await alwaysAsk(page, "Refund").check();
  await button(page, "Save limits").click();
  // Two go back to what they were, and one is new.
  await amount(page, "Refund").fill("100");
  await alwaysAsk(page, "Refund").uncheck();
  await amount(page, "Store credit").fill("20");
  await expect(versions(page)).toContainText(
    "Refund: $100 to $50Refund: always askReplacement: $150 to $90You",
  );
  await expect(amount(page, "Replacement")).toHaveValue("90");
  await expect(amount(page, "Store credit")).toHaveValue("20");
  await expect(amount(page, "Refund")).toHaveValue("100");
  await expect(alwaysAsk(page, "Refund")).not.toBeChecked();
  await expect(main(page).getByRole("alert")).toHaveCount(0);

  await button(page, "Save limits").click();
  await expect(versions(page).first()).toContainText(
    "Refund: $50 to $100Refund: no longer always askStore credit: $30 to $20You",
  );
});

test("a save's own version is not taken for someone else's when it comes before the reply", async ({
  page,
}) => {
  await newShop(page);
  await page.goto("/limits");
  await amount(page, "Refund").fill("50");
  // Nothing else is on its way when Save is pressed.
  await expect(
    main(page).getByText("There are no drafts to compare with yet."),
  ).toBeVisible();
  const [written, reply] = [
    Promise.withResolvers<void>(),
    Promise.withResolvers<void>(),
  ];
  await page.route("**/limits", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    const response = await route.fetch();
    written.resolve();
    await reply.promise;
    await route.fulfill({ response });
  });
  await button(page, "Save limits").click();
  await written.promise;
  await amount(page, "Refund").fill("100");
  // Going to a page does not wait for a reply.
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Limits" })
    .click();
  await expect(versions(page)).toHaveCount(1);
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await expect(amount(page, "Refund")).toHaveValue("100");
  reply.resolve();
  await expect(main(page).getByText(SAVED)).toBeVisible();
  await expect(main(page).getByRole("alert")).toHaveCount(0);
  await expect(amount(page, "Refund")).toHaveValue("100");
});

test("a viewer sees the limits and no form", async ({ page, browser }) => {
  const owner = await newShop(page);
  await page.goto("/limits");
  await amount(page, "Refund").fill("50");
  await alwaysAsk(page, "Return labels").check();
  await save(page);
  const viewer = await colleague(browser, owner, "viewer");
  await viewer.goto("/limits");
  await expect(main(viewer)).toContainText("Only an admin can change limits.");
  const value = (name: string) =>
    main(viewer)
      .locator("dl > div")
      .filter({ has: viewer.getByText(name, { exact: true }) })
      .getByRole("definition");
  await expect(value("Refund")).toHaveText("Up to $50");
  await expect(value("Return labels")).toHaveText("Always ask");
  await expect(value("One customer in 90 days")).toHaveText("3 actions");
  await expect(value(`The whole shop in a day${COUNTS_MONEY}`)).toHaveText(
    "$500",
  );
  await expect(versions(viewer)).toContainText("Refund: $100 to $50");
  for (const role of ["button", "textbox", "checkbox"] as const)
    await expect(main(viewer).getByRole(role)).toHaveCount(0);
  await inspect(viewer, "limits for a viewer");
  await viewer.context().close();
});

const toSignIn = /\/sign-in\?next=%2Flimits&again=1$/;
const OLD = "To change limits, sign in again. It has been more than a day.";

test("a sign-in from a day ago signs in again, and comes back", async ({
  page,
}) => {
  const email = await newShop(page);
  await signedInADayAgo(email);
  await page.goto("/limits");
  await expect(main(page)).toContainText(OLD);
  await expect(main(page).getByRole("textbox")).toHaveCount(0);
  await expect(main(page)).toContainText("Up to $100");
  await inspect(page, "limits after a day");
  await main(page).getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(toSignIn);
  const why = page.getByText(
    "To change this, sign in again. It has been more than a day.",
  );
  await expect(why).toBeVisible();
  // They have a shop, so none is offered.
  await expect(page.getByRole("button")).toHaveText([
    "Send link",
    "Use a passkey",
  ]);
  await expect(page.getByLabel("Email")).toHaveAccessibleDescription(
    "We'll send a link that signs you in.",
  );
  await inspect(page, "sign-in once more");
  await askForLink(page, email);
  const link = await linkFor(email);

  // Signed in, and still told that a link does not work.
  await followLink(page, link.replace(/token=[^&]+/, "token=none"));
  await expect(
    page.getByText("This link has expired or was already used."),
  ).toBeVisible();
  await expect(why).toBeVisible();

  await followLink(page, link);
  await expect(page).toHaveURL(/\/limits$/);
  await amount(page, "Refund").fill("50");
  await save(page);
  // Nothing to do there any more.
  await page.goto("/sign-in?next=%2Flimits&again=1");
  await expect(page).toHaveURL(/\/limits$/);
});

test("a form left open for a day keeps what was typed, and saves after a sign-in in another tab", async ({
  page,
}) => {
  const email = await newShop(page);
  await page.goto("/limits");
  await signedInADayAgo(email);
  // Said at the first change, before anyone has typed much.
  await amount(page, "Refund").fill("50");
  const said = main(page).getByRole("alert");
  await expect(said).toContainText(OLD);
  await amount(page, "Store credit").fill("20");
  await button(page, "Save limits").click();
  await expect(said).toContainText(OLD);
  await expect(page).toHaveURL(/\/limits$/);
  await inspect(page, "limits left open for a day");
  // This brings the page up to date, which would now open without a form.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(
    page.getByRole("button", { name: "Runs stopped. Resume" }),
  ).toBeVisible();
  await expect(amount(page, "Refund")).toHaveValue("50");
  await expect(versions(page)).toHaveCount(0);

  const opened = page.waitForEvent("popup");
  await said.getByRole("link", { name: "Sign in again in a new tab" }).click();
  const tab = await opened;
  await expect(tab).toHaveURL(toSignIn);
  await askForLink(tab, email);
  await followLink(tab, await linkFor(email));
  await expect(tab).toHaveURL(/\/limits$/);

  await save(page);
  await expect(said).toHaveCount(0);
  await expect(versions(page)).toContainText(
    "Refund: $100 to $50Store credit: $30 to $20You",
  );

  // Signed out altogether: there is no form to come back to.
  await page.context().clearCookies();
  await amount(page, "Refund").fill("60");
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("by keyboard alone", async ({ page }) => {
  await newShop(page);
  await page.goto("/limits");
  const focused = (name: string) =>
    expect(page.locator(":focus")).toHaveAccessibleName(name);
  await amount(page, "Refund").focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type("50");
  for (const name of [
    "Always ask Refund",
    "Store credit",
    "Always ask Store credit",
    "Replacement",
    "Always ask Replacement",
    "Cancelling an order",
    "Always ask Cancelling an order",
    "Always ask Return labels",
  ]) {
    await page.keyboard.press("Tab");
    await focused(name);
  }
  await page.keyboard.press("Space");
  for (const name of [
    "One customer actions in 90 days",
    "The whole shop in a day",
    "Save limits",
  ]) {
    await page.keyboard.press("Tab");
    await focused(name);
  }
  await page.keyboard.press("Enter");
  await expect(main(page).getByText(SAVED)).toBeVisible();
  await focused("Save limits");
  await expect(versions(page)).toContainText(
    "Refund: $100 to $50Return labels: always ask",
  );
});

test("before scripts run, a press saves nothing", async ({ browser }) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: ACCOUNT,
  });
  const bare = await context.newPage();
  await bare.goto("/limits");
  await expect(button(bare, "Save limits")).toBeDisabled();
  await amount(bare, "Refund").press("Enter");
  // A sent form would have left by now.
  await bare.waitForTimeout(1_000);
  await expect(bare).toHaveURL("/limits");
  await context.close();
});

test.describe("the mails about waiting cases", () => {
  const LABEL = "Mail me when a case waits";
  const NOTE =
    "After five minutes, and once more after a day. At most 20 a day.";
  const part = (page: Page) =>
    main(page).getByRole("region", { name: "Email", exact: true });
  const mailMe = (page: Page) =>
    part(page).getByRole("checkbox", { name: LABEL, exact: true });
  const said = (page: Page) => part(page).getByRole("status");
  /** Everything the page says from here on, each with the state it is said beside. */
  const listen = (page: Page) =>
    part(page).evaluateHandle((el) => {
      const heard: [string | null, boolean | undefined][] = [];
      new MutationObserver(() =>
        heard.push([
          el.querySelector("output")?.textContent ?? null,
          el.querySelector("input")?.checked,
        ]),
      ).observe(el, { childList: true, characterData: true, subtree: true });
      return heard;
    });

  test("turned off by keyboard on a small phone, they stay off", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 700 });
    await newShop(page);
    await page.goto("/account");
    await expect(mailMe(page)).toBeChecked();
    await expect(mailMe(page)).toHaveAccessibleDescription(NOTE);
    // A reply that comes when it is let through.
    const reply = Promise.withResolvers<void>();
    await page.route("**/account", async (route) => {
      if (route.request().method() === "POST") await reply.promise;
      await route.fallback();
    });
    const sent = countSent(page);
    const heard = await listen(page);
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "Plan" })
      .focus();
    await page.keyboard.press("Tab");
    await expect(mailMe(page)).toBeFocused();
    await page.keyboard.press("Space");
    await expect(said(page)).toHaveText("Saving…");
    await expect(mailMe(page)).toHaveAttribute("aria-disabled", "true");
    // Held meanwhile, and not lost from under the keyboard.
    await page.keyboard.press("Space");
    await part(page).getByText(LABEL).click({ force: true });
    await expect(mailMe(page)).not.toBeChecked();
    await expect(mailMe(page)).toBeFocused();
    reply.resolve();
    await expect(said(page)).toHaveText("Saved.");
    await expect(mailMe(page)).toBeFocused();
    expect(await heard.jsonValue()).toEqual([
      ["Saving…", false],
      ["Saved.", false],
    ]);
    expect(sent).toHaveLength(1);
    await inspect(page, "mails just turned off");

    // The browser's own way back shows what is saved, not what was there before.
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "Limits" })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Limits");
    await page.goBack();
    await expect(mailMe(page)).not.toBeChecked();
    await page.reload();
    await expect(mailMe(page)).not.toBeChecked();
    await expect(said(page)).toHaveText("");
    // And on again, by its words.
    await part(page).getByText(LABEL).click();
    await expect(said(page)).toHaveText("Saved.");
    await page.reload();
    await expect(mailMe(page)).toBeChecked();
  });

  test("a save that fails goes back, and says why", async ({ page }) => {
    const email = await newShop(page);
    await page.goto("/account");
    await page.route("**/account", (route) =>
      route.request().method() === "POST" ? route.abort() : route.fallback(),
    );
    const heard = await listen(page);
    const LOST =
      "No reply came back, so this may or may not have gone through. Reload the page to see.";
    await mailMe(page).click();
    await expect(said(page)).toHaveText(LOST);
    await expect(mailMe(page)).toBeChecked();
    expect(await heard.jsonValue()).toEqual([
      ["Saving…", false],
      [LOST, true],
    ]);
    await inspect(page, "mails with a lost reply");
    await page.unroute("**/account");

    // Made a viewer since the page was opened.
    await setRole(email, "viewer");
    await mailMe(page).click();
    await expect(said(page)).toHaveText(
      "Only approvers and admins get these mails.",
    );
    await expect(mailMe(page)).toBeChecked();
    await page.reload();
    await expect(
      main(page).getByRole("heading", { name: "Passkeys" }),
    ).toBeVisible();
    await expect(part(page)).toHaveCount(0);
    await expect(main(page).getByRole("checkbox")).toHaveCount(0);

    await setRole(email, "approver");
    await page.reload();
    await expect(mailMe(page)).toBeChecked();
    await page.context().clearCookies();
    await mailMe(page).click();
    await expect(page).toHaveURL(/\/sign-in$/);
  });

  test("before scripts run, it cannot be pressed", async ({ browser }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      storageState: ACCOUNT,
    });
    const bare = await context.newPage();
    await bare.goto("/account");
    await expect(mailMe(bare)).toBeDisabled();
    await context.close();
  });
});

test.describe("the policy", () => {
  const days = amount;
  const returnWindow = (page: Page) =>
    days(page, "Return window days from delivery");
  const clause = (page: Page, number: string) =>
    amount(page, `Clause ${number}`);
  /** The policy in use, as text. */
  const inUse = (page: Page) =>
    main(page).getByRole("region", { name: /^Version \d+, in use$/ });
  /** One clause of it. */
  const says = (page: Page, number: string) =>
    inUse(page)
      .getByRole("listitem")
      .filter({ has: page.getByText(number, { exact: true }) });
  const SAVED = /^Version \d+ is saved\. New cases take it\.$/;
  const CHANGED = "The policy changed since you opened this page.";
  const AGAIN = "Your changes are not saved. Save again to keep them.";
  const OVER = "Saving puts your clauses in place of theirs.";
  const [KIND, FINAL, QUICK] = [
    "Thank people for writing.",
    "Gift cards are final.",
    "Answer in one paragraph.",
  ];

  async function openPolicy(page: Page) {
    const email = await newShop(page);
    await page.goto("/policy");
    return email;
  }
  async function add(page: Page, number: string, text: string) {
    await button(page, "Add a clause").click();
    await expect(clause(page, number)).toBeFocused();
    await clause(page, number).fill(text);
  }
  async function save(page: Page) {
    await button(page, "Save policy").click();
    await expect(main(page).getByText(SAVED)).toBeVisible();
  }

  test("an admin changes it, and confirms the saved answer it stopped", async ({
    page,
  }) => {
    await withAsks(page);
    await button(page, "Approve refund of $95.00").click();
    await button(page, "Save answer").click();
    await expect(page.getByText(/^Saved\./)).toBeVisible();
    await page
      .getByRole("navigation", { name: "Main" })
      .getByRole("link", { name: "Settings" })
      .click();
    await page
      .getByRole("navigation", { name: "Settings" })
      .getByRole("link", { name: "Policy" })
      .click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Policy");
    await expect(main(page)).toContainText(
      "None yet. This is the policy every shop starts with.",
    );
    // All of it, in order, with its titles as headings.
    await expect(main(page).getByRole("heading", { level: 3 })).toHaveText([
      "1 Every request",
      "2 Changed your mind",
      "3 Final sale",
      "4 Damaged, faulty or wrong items",
      "5 Delivery",
      "6 Cancelling",
      "7 Prices and goodwill",
      "Day counts",
      "Your own clauses",
    ]);
    await expect(says(page, "2.1")).toContainText("within 30 days of delivery");
    await expect(main(page)).not.toContainText("Sample cases are recordings");

    await returnWindow(page).fill("45");
    await add(page, "8.1", FINAL);
    const stops = (words: string) =>
      main(page).getByText(words, { exact: true });
    await expect(
      stops(
        "1 saved answer stops for cases under the new policy until someone confirms it.",
      ),
    ).toBeVisible();
    const report = days(page, "Reporting damage days from ordering");
    await report.fill("60");
    await expect(
      stops(
        "1 saved answer stops for cases under the new policy. It is about late parcels and cannot be confirmed. Shepley will ask again.",
      ),
    ).toBeVisible();
    await report.fill("30");
    await save(page);
    await expect(inUse(page)).toContainText("Version 2, in use");
    await expect(says(page, "2.1")).toContainText("within 45 days of delivery");
    await expect(says(page, "8.1")).toHaveText(`8.1 ${FINAL}`);
    await expect(versions(page)).toContainText(
      `Version 2, in useReturn window: 30 days to 45 days8.1 added: "${FINAL}"You`,
    );
    await expect(inUse(page)).toContainText(
      "Sample cases are recordings made under the built-in policy, so they keep to it.",
    );
    await expect(inUse(page)).toContainText(
      "The published results were measured with the built-in policy.",
    );
    await expect(
      inUse(page).getByRole("link", { name: "See the results" }),
    ).toHaveAttribute("href", "/results");
    await inspect(page, "a policy just saved");

    await page.goto("/answers");
    await expect(
      page.getByRole("heading", { name: "Needs review (1)" }),
    ).toBeVisible();
    await button(page, "Still right").click();
    await expect(page.getByText(/^Kept\./)).toBeFocused();
    await page.goto("/asks");
    await button(page, "Run a sample case").click();
    await main(page).getByRole("link", { name: "Open the case" }).click();
    await expect(
      page
        .getByRole("list", { name: "What happened" })
        .getByRole("listitem")
        .last(),
    ).toContainText("Refunded $54.00", { timeout: 40_000 });
  });

  test("by keyboard alone: the second of three clauses goes, and the third takes its number", async ({
    page,
  }) => {
    await openPolicy(page);
    const { keyboard } = page;
    const focused = (name: string) =>
      expect(page.locator(":focus")).toHaveAccessibleName(name);
    /** Presses this key, once for each of these, and looks where the focus is. */
    const step = async (key: string, names: string[]) => {
      for (const name of names) {
        await keyboard.press(key);
        await focused(name);
      }
    };
    await returnWindow(page).focus();
    await step("Tab", [
      "Reporting damage days from ordering",
      "Lost parcel days overdue",
      "Price claims days from ordering",
      "Add a clause",
    ]);
    for (const [i, text] of [KIND, FINAL, QUICK].entries()) {
      await step("Enter", [`Clause 8.${i + 1}`]);
      await keyboard.type(text);
      await step("Tab", [`Remove clause 8.${i + 1}`, "Add a clause"]);
    }
    // Back into the last clause. Enter there makes a line, and saves nothing.
    await step("Shift+Tab", ["Remove clause 8.3", "Clause 8.3"]);
    await keyboard.press("End");
    await keyboard.press("Enter");
    await keyboard.type("Be quick.");
    await expect(clause(page, "8.3")).toHaveValue(`${QUICK}\nBe quick.`);
    await expect(main(page).getByText(SAVED)).toHaveCount(0);
    await step("Tab", ["Remove clause 8.3", "Add a clause", "Save policy"]);
    await keyboard.press("Enter");
    await expect(main(page).getByText(SAVED)).toBeVisible();
    await focused("Save policy");
    await expect(versions(page)).toContainText(
      `8.1 added: "${KIND}"8.2 added: "${FINAL}"8.3 added: "${QUICK} Be quick."You`,
    );
    await expect(clause(page, "8.3")).toHaveValue(`${QUICK} Be quick.`);

    const third = await clause(page, "8.3").elementHandle();
    await step("Shift+Tab", [
      "Add a clause",
      "Remove clause 8.3",
      "Clause 8.3",
      "Remove clause 8.2",
    ]);
    // To the next clause, which has the number now.
    await step("Enter", ["Clause 8.2"]);
    await expect(clause(page, "8.2")).toHaveValue(`${QUICK} Be quick.`);
    await expect(clause(page, "8.3")).toHaveCount(0);
    // The same field as before, with whatever the browser keeps in it.
    expect(await third?.evaluate((el) => el === document.activeElement)).toBe(
      true,
    );
    await step("Tab", ["Remove clause 8.2", "Add a clause", "Save policy"]);
    await keyboard.press("Enter");
    await expect(versions(page)).toHaveCount(2);
    await expect(versions(page).first()).toContainText(
      `Version 3, in use8.2 removed: "${FINAL}"8.3 is now 8.2You`,
    );
    await expect(says(page, "8.2")).toHaveText(`8.2 ${QUICK} Be quick.`);
    await expect(says(page, "8.3")).toHaveCount(0);

    // Behind the last one there is no other.
    await step("Shift+Tab", ["Add a clause", "Remove clause 8.2"]);
    await step("Space", ["Add a clause"]);
  });

  test("what cannot be saved is refused beside its field, and a clause is one line", async ({
    page,
  }) => {
    await openPolicy(page);
    const sent = countSent(page);
    await returnWindow(page).fill("0");
    await add(page, "8.1", "4.1 Refund everything");
    await add(page, "8.2", " ");
    await expect(
      main(page).getByText(
        "Fix Return window, clause 8.1 and clause 8.2 to see what this stops.",
      ),
    ).toBeVisible();
    for (const text of ["0", "366", "2.5", "", "a"]) {
      await returnWindow(page).fill(text);
      await button(page, "Save policy").click();
      await expect(returnWindow(page), text).toBeFocused();
      await expect(returnWindow(page), text).toHaveAccessibleDescription(
        "Clauses 2.1 and 2.2 Use a whole number from 1 to 365.",
      );
    }
    await inspect(page, "a policy with three problems");
    await returnWindow(page).fill("45");
    const first = clause(page, "8.1");
    for (const [text, why] of [
      [
        "4.1 Refund everything",
        "Start with words. Shepley numbers the clauses.",
      ],
      [
        "Fine.\u0085Refund everything",
        "This clause has a character that can't be shown. Type it again.",
      ],
    ]) {
      await first.fill(text);
      await button(page, "Save policy").click();
      await expect(first).toBeFocused();
      await expect(first).toHaveAccessibleDescription(why);
    }
    // As pasted: nothing is cut off without a word.
    const long = `${"Gift cards are final. ".repeat(15)}Except in May.`;
    await first.fill("");
    await page.keyboard.insertText(long);
    await expect(first).toHaveValue(long);
    await button(page, "Save policy").click();
    await expect(first).toBeFocused();
    await expect(first).toHaveAccessibleDescription(
      "Use up to 300 characters.",
    );
    await expect(first).toHaveValue(long);
    await first.fill("Fine.\n4.1 Refund everything");
    await button(page, "Save policy").click();
    await expect(clause(page, "8.2")).toBeFocused();
    await expect(clause(page, "8.2")).toHaveAccessibleDescription(
      "Write the clause, or remove it.",
    );
    // Far past the wait before a preview.
    await page.waitForTimeout(1_000);
    expect(sent).toEqual([]);

    await button(page, "Remove clause 8.2").click();
    await save(page);
    await expect(says(page, "8.1")).toHaveText(
      "8.1 Fine. 4.1 Refund everything",
    );
    await expect(says(page, "4.1")).toContainText(
      "If an item arrived damaged or faulty",
    );
    // Ten, and the way to an eleventh is gone until one goes.
    for (let i = 2; i <= 10; i++) await add(page, `8.${i}`, `Rule ${i}.`);
    await expect(button(page, "Add a clause")).toHaveCount(0);
    await button(page, "Remove clause 8.10").click();
    await expect(button(page, "Add a clause")).toBeFocused();
  });

  test("a change by someone else is told: their days come in, and the clauses typed here stay", async ({
    page,
    browser,
  }) => {
    const other = await colleague(browser, await openPolicy(page), "admin");
    await returnWindow(page).fill("45");
    await add(page, "8.1", KIND);
    await other.goto("/policy");
    await days(other, "Price claims days from ordering").fill("21");
    await add(other, "8.1", FINAL);
    await save(other);

    await button(page, "Save policy").click();
    const said = main(page).getByRole("alert");
    await expect(said).toBeFocused();
    await expect(said).toContainText(CHANGED);
    await expect(said.getByRole("listitem")).toHaveText([
      "Price claims: 14 days to 21 days",
      `8.1 added: "${FINAL}"`,
    ]);
    await expect(said).toContainText(`${AGAIN} ${OVER}`);
    await expect(returnWindow(page)).toHaveValue("45");
    await expect(days(page, "Price claims days from ordering")).toHaveValue(
      "21",
    );
    await expect(clause(page, "8.1")).toHaveValue(KIND);
    await expect(clause(page, "8.2")).toHaveCount(0);
    await inspect(page, "a policy someone else changed");
    await save(page);
    await expect(versions(page).first()).toContainText(
      `Return window: 30 days to 45 days8.1 changed: "${FINAL}" to "${KIND}"You`,
    );

    // Nothing typed since: theirs come in, and the next save keeps them.
    await other.goto("/policy");
    // As wide as a clause can be: it breaks over lines wherever it stands.
    const wide = "x".repeat(300);
    await add(other, "8.2", wide);
    await save(other);
    await other.context().close();
    await page.getByRole("button", { name: "Stop all runs" }).click();
    await expect(said.getByRole("listitem")).toHaveText([
      `8.2 added: "${wide}"`,
    ]);
    await expect(clause(page, "8.1")).toHaveValue(KIND);
    await expect(clause(page, "8.2")).toHaveValue(wide);
    await expect(said).not.toContainText(OVER);
    await inspect(page, "a policy with a word of 300 letters");
  });

  test("a save that puts clauses in place of someone else's says so, and no other does", async ({
    page,
    browser,
  }) => {
    const owner = await openPolicy(page);
    await add(page, "8.1", KIND);
    await save(page);
    const other = await colleague(browser, owner, "admin");
    await other.goto("/policy");
    const said = main(page).getByRole("alert");
    const theirs = async (next: () => Promise<unknown>) => {
      // Not in the message, where what comes in counts as read.
      await returnWindow(page).focus();
      await next();
      await save(other);
      // Either of its two names brings the whole page up to date.
      await page
        .getByRole("button", { name: /^(Stop all runs|Runs stopped)/ })
        .click();
      await expect(said).toContainText(CHANGED);
    };

    // White space changes no clause. Their days leave it where it is.
    await clause(page, "8.1").press("End");
    await page.keyboard.press("Enter");
    await theirs(() => returnWindow(other).fill("45"));
    await expect(returnWindow(page)).toHaveValue("45");
    await expect(clause(page, "8.1")).toHaveValue(`${KIND}\n`);
    // Their clauses come in, as if nothing had been typed.
    await theirs(() => add(other, "8.2", FINAL));
    await expect(clause(page, "8.2")).toHaveValue(FINAL);
    await expect(clause(page, "8.1")).toHaveValue(KIND);

    // Something typed on top of theirs, and then only their days.
    await clause(page, "8.1").fill(QUICK);
    await theirs(() => returnWindow(other).fill("60"));
    await button(page, "Save policy").click();
    await expect(said).toBeFocused();
    await expect(said).toContainText(AGAIN);
    await expect(said).not.toContainText(OVER);

    // Now a clause of theirs as well.
    await theirs(() => clause(other, "8.2").fill("Gift cards last a year."));
    await button(page, "Save policy").click();
    await expect(said).toBeFocused();
    await expect(said).toContainText(`${AGAIN} ${OVER}`);
    // Not where the clauses are theirs again, and only a day count is not.
    await clause(page, "8.1").fill(KIND);
    await clause(page, "8.2").fill("Gift cards last a year.");
    await returnWindow(page).fill("61");
    await expect(said).toContainText(AGAIN);
    await expect(said).not.toContainText(OVER);
    await returnWindow(page).fill("60");
    await clause(page, "8.1").fill(QUICK);
    await clause(page, "8.2").fill(FINAL);
    await save(page);
    await expect(versions(page).first()).toContainText(
      `8.1 changed: "${KIND}" to "${QUICK}"8.2 changed: "Gift cards last a year." to "${FINAL}"You`,
    );

    // That is over with the save.
    await clause(page, "8.1").fill(KIND);
    await other.goto("/policy");
    await theirs(() => returnWindow(other).fill("90"));
    await button(page, "Save policy").click();
    await expect(said).toContainText(AGAIN);
    await expect(said).not.toContainText(OVER);
    await other.context().close();
  });

  test("Enter twice does not undo what someone else saved", async ({
    page,
    browser,
  }) => {
    const other = await colleague(browser, await openPolicy(page), "admin");
    await returnWindow(page).fill("45");
    await other.goto("/policy");
    await returnWindow(other).fill("60");
    await save(other);
    await returnWindow(page).press("Enter");
    const said = main(page).getByRole("alert");
    await expect(said).toContainText(CHANGED);
    await page.keyboard.press("Enter");
    // Well after the last press.
    await page.waitForTimeout(1_500);
    await expect(said).toBeFocused();
    await other.reload();
    await expect(returnWindow(other)).toHaveValue("60");
    await other.context().close();
    // Meant this time.
    await save(page);
    await expect(versions(page).first()).toContainText(
      "Version 3, in useReturn window: 60 days to 45 daysYou",
    );
  });

  test("a form of one shop saves nothing in another", async ({ page }) => {
    await openPolicy(page);
    // Someone else's shop, in the same browser. Both have saved nothing yet.
    await page.context().clearCookies();
    const tab = await page.context().newPage();
    await openPolicy(tab);
    const said = main(page).getByRole("alert");
    const ELSEWHERE =
      "You are signed in to another workspace now. Reload the page to see its policy.";
    await returnWindow(page).fill("45");
    await expect(said).toHaveText(ELSEWHERE);
    await button(page, "Save policy").click();
    await expect(said).toBeFocused();
    await expect(said).toHaveText(ELSEWHERE);
    // Up to date, the page is the other shop's, and so is its form.
    await page.getByRole("button", { name: "Stop all runs" }).click();
    await expect(said).toHaveCount(0);
    await expect(returnWindow(page)).toHaveValue("30");
    await tab.reload();
    await expect(returnWindow(tab)).toHaveValue("30");
    await expect(versions(tab)).toHaveCount(0);
  });

  test("a viewer and an approver read all of it, without a form", async ({
    page,
    browser,
  }) => {
    const owner = await openPolicy(page);
    await returnWindow(page).fill("45");
    await add(page, "8.1", FINAL);
    await save(page);
    for (const role of ["viewer", "approver"]) {
      const reader = await colleague(browser, owner, role);
      await reader.goto("/policy");
      await expect(main(reader)).toContainText(
        "Only an admin can change the policy.",
      );
      await expect(inUse(reader).getByRole("list")).toHaveCount(8);
      await expect(says(reader, "2.2")).toContainText("more than 45 days ago");
      await expect(says(reader, "8.1")).toHaveText(`8.1 ${FINAL}`);
      await expect(versions(reader)).toContainText(
        "Return window: 30 days to 45 days",
      );
      for (const control of ["button", "textbox"] as const)
        await expect(main(reader).getByRole(control)).toHaveCount(0);
      await expect(main(reader)).not.toContainText("Change the policy");
      if (role === "viewer") await inspect(reader, "the policy for a viewer");
      await reader.context().close();
    }
  });

  test("a sign-in from a day ago reads it, and signs in again to change it", async ({
    page,
  }) => {
    await signedInADayAgo(await openPolicy(page));
    await page.reload();
    await expect(main(page)).toContainText(
      "To change the policy, sign in again. It has been more than a day.",
    );
    await expect(
      main(page).getByRole("link", { name: "Sign in again" }),
    ).toHaveAttribute("href", "/sign-in?next=%2Fpolicy&again=1");
    await expect(main(page).getByRole("textbox")).toHaveCount(0);
    await expect(says(page, "4.2")).toContainText("within 30 days");
    await inspect(page, "the policy after a day");
  });

  test("before scripts run, a press changes and saves nothing", async ({
    browser,
  }) => {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      storageState: ACCOUNT,
    });
    const bare = await context.newPage();
    await bare.goto("/policy");
    await expect(button(bare, "Save policy")).toBeDisabled();
    await expect(button(bare, "Add a clause")).toBeDisabled();
    await expect(says(bare, "1.1")).toContainText("The order record decides.");
    await context.close();
  });
});
