import type { Page } from "@playwright/test";
import {
  colleague,
  emailOf,
  expect,
  invited,
  setRole,
  signedInADayAgo,
  tabTo,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

test.describe.configure({ timeout: 120_000 });
test.use({ viewport: { width: 375, height: 700 } });

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
const rows = (page: Page) => main(page).getByRole("listitem");
const phone = { width: 375, height: 700 };

/** The admin of a store's workspace that nobody else is in yet. */
async function admin(page: Page) {
  const { email } = await invited(page);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await expect(page).toHaveURL(/\/asks$/);
  return email;
}

test("an admin removes somebody, by keyboard on a small phone", async ({
  page,
  browser,
}) => {
  const me = await admin(page);
  const approver = await colleague(browser, me, "approver");
  const viewer = await colleague(browser, me, "viewer");
  const [gone, stays] = [await emailOf(approver), await emailOf(viewer)];
  await approver.goto("/account");
  await viewer.goto("/people");
  await expect(main(viewer)).toContainText(
    "Only an admin can remove somebody.",
  );
  await expect(rows(viewer)).toHaveCount(3);
  await expect(main(viewer).getByRole("button")).toHaveCount(0);
  await inspect(viewer, "the people, for a viewer");

  await page.goto("/account");
  const settings = page.getByRole("navigation", { name: "Settings" });
  await tabTo(page, settings.getByRole("link", { name: "People" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/people$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("People");
  await expect(rows(page)).toHaveCount(3);
  await expect(rows(page).filter({ hasText: me })).toContainText(
    /Admin, since .+\. This is you\. Leave on the Account page/,
  );
  await inspect(page, "the people");
  await page.setViewportSize(phone);

  // The first press asks, and what does no harm has the focus then.
  const remove = button(page, `Remove ${gone}`);
  await tabTo(page, remove);
  await page.keyboard.press("Enter");
  await expect(button(page, "Keep them")).toBeFocused();
  await expect(button(page, "Remove them")).toHaveAccessibleDescription(
    "Their account and sign-in are deleted at once. What they decided stays, with their name and email address. Keys that they made or saw go on working. Revoke those under API keys. This can’t be undone.",
  );
  await inspect(page, "somebody about to be removed");
  await page.setViewportSize(phone);
  await page.keyboard.press("Enter");
  await expect(remove).toBeFocused();
  await page.keyboard.press("Enter");
  await tabTo(page, button(page, "Remove them"));
  await page.keyboard.press("Enter");
  await expect(main(page).getByRole("status")).toHaveText(
    `${gone} is removed.`,
  );
  await expect(
    page.getByRole("heading", { name: "In this workspace" }),
  ).toBeFocused();
  await expect(rows(page)).toHaveCount(2);
  await inspect(page, "somebody was removed");

  // Their page is still open, and leads nowhere any more.
  await approver.getByRole("navigation").getByText("Limits").click();
  await expect(approver).toHaveURL(/\/sign-in(\?|$)/);
  await viewer.reload();
  await expect(main(viewer)).toContainText(stays);
  await expect(main(viewer)).not.toContainText(gone);
  await approver.context().close();
  await viewer.context().close();
});

test("a day after the sign-in the page asks for a new one, also when it was open before", async ({
  page,
  browser,
}) => {
  const me = await admin(page);
  const other = await colleague(browser, me, "viewer");
  const email = await emailOf(other);
  await other.context().close();
  await page.goto("/people");
  await signedInADayAgo(me);
  await button(page, `Remove ${email}`).click();
  await button(page, "Remove them").click();
  const said = main(page).getByRole("alert");
  await expect(said).toContainText("To remove somebody, sign in again.");
  await inspect(page, "a removal that needs a new sign-in");
  await expect(said.getByRole("link")).toHaveAttribute(
    "href",
    "/sign-in?next=%2Fpeople&again=1",
  );
  await page.reload();
  await expect(main(page).getByRole("button")).toHaveCount(0);
  await expect(main(page)).toContainText("To remove somebody, sign in again.");
  await expect(rows(page)).toHaveCount(2);
});

test("somebody leaves alone, by keyboard, and the last admin cannot", async ({
  page,
  browser,
}) => {
  const me = await admin(page);
  await page.goto("/account");
  await expect(main(page)).toContainText(
    "You are the only admin here, so your account can only go together with the workspace.",
  );
  await expect(button(page, "Delete my account")).toHaveCount(0);
  await inspect(page, "the account of the last admin of a store");

  const other = await colleague(browser, me, "admin");
  await other.setViewportSize(phone);
  await other.goto("/account");
  await expect(button(other, "Delete everything")).toBeVisible();
  await inspect(other, "the account of one of two admins of a store");
  await other.setViewportSize(phone);
  const leave = button(other, "Delete my account");
  await tabTo(other, leave);
  await other.keyboard.press("Enter");
  await expect(button(other, "Keep my account")).toBeFocused();
  // Meanwhile the first one is no admin any more, so this is the last.
  await setRole(me, "approver");
  await tabTo(other, button(other, "Delete it"));
  await other.keyboard.press("Enter");
  await expect(main(other).getByRole("alert")).toHaveText(
    "You are the only admin now, so nothing was deleted. Reload the page.",
  );
  await setRole(me, "admin");
  await tabTo(other, button(other, "Delete it"));
  await other.keyboard.press("Enter");
  await expect(other).toHaveURL("/");
  await other.goto("/asks");
  await expect(other).toHaveURL(/\/sign-in\?next=/);
  await other.context().close();

  // The workspace is as it was, and the one who stayed is in it.
  await page.goto("/people");
  await expect(rows(page)).toHaveCount(1);
  await expect(main(page)).toContainText(me);
  await expect(main(page).getByRole("button")).toHaveCount(0);
});
