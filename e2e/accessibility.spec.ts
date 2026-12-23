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
    ["/asks", "Asks"],
    ["/cases", "Cases"],
    ["/answers", "Answers"],
    ["/shop", "Orders"],
    ["/shop?find=torn", "Orders"],
    ["/shop/10482", "Order 10482"],
    ["/account", "Account"],
    ["/nothing-here", "Page not found"],
  ])
    test(path, async ({ page }) => {
      await page.goto(path);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(heading);
      await page.waitForLoadState("networkidle");
      await inspect(page, path);
    });
});
