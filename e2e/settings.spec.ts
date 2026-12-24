import type { Page } from "@playwright/test";
import {
  ACCOUNT,
  askForLink,
  colleague,
  expect,
  followLink,
  linkFor,
  nameWorkspace,
  signedInADayAgo,
  signInAsNewPerson,
  test,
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
const SAVED = "Saved. They hold from now on, for open cases too.";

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
  for (const text of ["100,50", "1e3", "-5", "", "42.505", "10,001"]) {
    await refund.fill(text);
    await button(page, "Save limits").click();
    await expect(refund, text).toBeFocused();
    await expect(refund, text).toHaveAttribute("aria-invalid", "true");
    await expect(refund, text).toHaveAccessibleDescription(
      "Use an amount like 42.50, up to $10,000.",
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
  // Said when a field is left, so nobody has to press Save to hear of it.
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
    "Use an amount like 42.50, up to $100,000.",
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

test("a press on Save counts, though it is what leaves the wrong field", async ({
  page,
}) => {
  // Tall enough not to scroll: the browser cannot hold the button in its place.
  await page.setViewportSize({ width: 1280, height: 1800 });
  await newShop(page);
  await page.goto("/limits");
  await amount(page, "Refund").fill("100,50");
  await button(page, "Save limits").click();
  await expect(amount(page, "Refund")).toHaveAttribute("aria-invalid", "true");
  await expect(amount(page, "Refund")).toBeFocused();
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
  await expect(said).toContainText(
    "The limits changed since you opened this page.",
  );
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

test("what is typed while a save is under way stays", async ({ page }) => {
  await newShop(page);
  await page.goto("/limits");
  await page.route("**/limits", async (route) => {
    if (route.request().method() === "POST")
      await new Promise((done) => setTimeout(done, 2_000));
    await route.fallback();
  });
  await amount(page, "Refund").fill("50.0");
  await button(page, "Save limits").click();
  await amount(page, "Store credit").fill("20");
  await expect(versions(page)).toHaveCount(1);
  await expect(versions(page)).not.toContainText("Store credit");
  await expect(amount(page, "Refund")).toHaveValue("50");
  await expect(amount(page, "Store credit")).toHaveValue("20");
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
  await expect(value("The whole shop in a day")).toHaveText("$500");
  await expect(versions(viewer)).toContainText("Refund: $100 to $50");
  for (const role of ["button", "textbox", "checkbox"] as const)
    await expect(main(viewer).getByRole(role)).toHaveCount(0);
  await inspect(viewer, "limits for a viewer");
  await viewer.context().close();
});

test("a sign-in from a day ago signs in again, and comes back", async ({
  page,
}) => {
  const email = await newShop(page);
  await page.goto("/limits");
  await signedInADayAgo(email);
  const toSignIn = /\/sign-in\?next=%2Flimits&again=1$/;
  // The page was opened before: what is saved from it is refused all the same.
  await amount(page, "Refund").fill("50");
  await button(page, "Save limits").click();
  await expect(page).toHaveURL(toSignIn);

  await page.goto("/limits");
  await expect(main(page)).toContainText(
    "To change limits, sign in again. It has been more than a day.",
  );
  await expect(main(page).getByRole("textbox")).toHaveCount(0);
  await expect(main(page)).toContainText("Up to $100");
  await inspect(page, "limits after a day");
  await main(page).getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(toSignIn);
  await askForLink(page, email);
  const link = await linkFor(email);
  await followLink(page, link);
  await expect(page).toHaveURL(/\/limits$/);
  await amount(page, "Refund").fill("50");
  await save(page);

  // Signed in, and still told that a link was used already.
  await followLink(page, link);
  await expect(
    page.getByText("This link has expired or was already used."),
  ).toBeVisible();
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
