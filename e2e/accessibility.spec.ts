import {
  ACCOUNT,
  askForLink,
  expect,
  linkFor,
  newEmail,
  signInAsNewPerson,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

test("signed-out screens and welcome", async ({ page }) => {
  await page.goto("/privacy");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Privacy");
  await inspect(page, "/privacy");
  await page.goto("/case-study");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "How Shepley was built",
  );
  await inspect(page, "/case-study");
  await page.goto("/sign-in?error=INVALID_TOKEN");
  await inspect(page, "sign-in with a message");
  const email = newEmail();
  await askForLink(page, email);
  await inspect(page, "link sent");
  await page.goto(await linkFor(email));
  await inspect(page, "the mailed link");
  await signInAsNewPerson(page);
  await inspect(page, "welcome");
});

test("the pages about the plan and who offers it", async ({ page }) => {
  for (const [path, heading] of [
    ["/pricing", "Pricing"],
    ["/about", "About Shepley"],
    ["/contact", "Contact"],
    ["/terms", "Terms"],
    ["/refunds", "Refunds"],
  ]) {
    await page.goto(path);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
    await inspect(page, path);
  }
});

test("a guest's screens", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Open a guest shop" }).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  await inspect(page, "a guest on /asks");
  await page.goto("/account");
  await inspect(page, "a guest on /account");
  await page.getByRole("button", { name: "Close this shop now" }).click();
  await inspect(page, "a guest about to close the shop");
});

test.describe("signed in", () => {
  test.use({ storageState: ACCOUNT });
  // The heading proves it is the right screen, and not an accessible error page.
  for (const [path, heading] of [
    ["/home", "Nothing needs you."],
    ["/asks", "Asks"],
    ["/cases", "Cases"],
    ["/answers", "Answers"],
    ["/shop", "Orders"],
    ["/shop?find=torn", "Orders"],
    ["/shop/10482", "Order 10482"],
    ["/account", "Account"],
    ["/limits", "Limits"],
    ["/policy", "Policy"],
    ["/keys", "API keys"],
    ["/plan", "Plan"],
    // The orders of a sample shop are made up, so nobody types a ticket there.
    ["/cases/new", "Page not found"],
    ["/nothing-here", "Page not found"],
  ])
    test(path, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await page.waitForLoadState("networkidle");
      await inspect(page, path);
    });
});

test("the results, and their tables on a small phone", async ({ page }) => {
  await page.goto("/results");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Results");
  await inspect(page, "/results");

  // Narrower than a table: it scrolls inside itself, and the page does not.
  await page.setViewportSize({ width: 375, height: 700 });
  // The last table, what a case costs, is narrow enough to need no such box.
  const tables = page.locator("main section[tabindex]").getByRole("table");
  await expect(tables).toHaveCount(3);
  for (const table of await tables.all()) {
    await table.evaluate((el) => {
      el.style.minWidth = "40rem";
    });
    const box = table.locator("..");
    // Chromium focuses any scrolling box. Not every browser does.
    await expect(box).toHaveAttribute("tabindex", "0");
    await box.focus();
    await expect(box).toBeFocused();
    await page.keyboard.press("ArrowRight");
    await expect
      .poll(() => box.evaluate((el) => el.scrollLeft))
      .toBeGreaterThan(0);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(
    375,
  );
});

// The result files stay on the server: a browser is sent the words alone.
test("no stored run is sent with the results", async ({ page }) => {
  const sent: Promise<string>[] = [];
  page.on("response", (response) => {
    const type = response.request().resourceType();
    if (["document", "script", "fetch"].includes(type))
      sent.push(response.text());
  });
  await page.goto("/results");
  await page.waitForLoadState("networkidle");
  const all = await Promise.all(sent);
  expect(all.length).toBeGreaterThan(1);
  for (const key of ["costMicros", "agentVersion", "refusedProposals"])
    expect(all.filter((body) => body.includes(key))).toHaveLength(0);
});
