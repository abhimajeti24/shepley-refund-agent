import type { Page } from "@playwright/test";
import {
  colleague,
  expect,
  nameWorkspace,
  signInAsNewPerson,
  test,
  withAsks,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test makes its own shop and plays sample cases through it.
test.describe.configure({ timeout: 120_000 });

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const asks = (page: Page) =>
  page.getByRole("navigation", { name: "Asks" }).getByRole("link");
const approve = (page: Page) =>
  page.getByRole("button", { name: "Approve refund of $95.00" });
const noReply =
  "No reply came back, so this may or may not have gone through. Reload the page to see.";

test("answer the sample ask with the keyboard", async ({ page }) => {
  await withAsks(page, 2);
  const [first, second] = [asks(page).nth(0), asks(page).nth(1)];
  await expect(first).toHaveAccessibleName(/order 11201/);
  await page.keyboard.press("j");
  await expect(second).toBeFocused();
  await page.keyboard.press("k");
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Refund $95.00 on order 11201?");
  await expect(heading(page)).toBeFocused();

  await page.keyboard.press("Control+Enter");
  await expect(page.getByText(/^Refunding \$95\.00 in \d s$/)).toBeVisible();
  // The approved ask stays, to offer saving its answer. Then the next one.
  await expect(
    page.getByRole("heading", { name: "Use this answer next time?" }),
  ).toBeFocused();
  await page.getByRole("button", { name: "Just this once" }).focus();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Refund $95.00 on order 11202?");
  await expect(heading(page)).toBeFocused();

  await page.keyboard.press("d");
  await expect(page.getByLabel("Why not?")).toBeFocused();
});

test("Home says what waits, and how the cases ended", async ({ page }) => {
  await withAsks(page);
  await page.goto("/home");
  await expect(heading(page)).toHaveText("1 case needs you.");
  const menu = page.getByRole("navigation", { name: "Main" });
  await expect(
    menu.getByRole("link", { name: "Asks 1 waiting" }),
  ).toBeVisible();
  await inspect(page, "/home with an ask");

  await page
    .getByRole("region", { name: "Waiting on you" })
    .getByRole("link", { name: /order 11201/ })
    .click();
  await approve(page).click();
  await expect(page.getByText(/^Refunding \$95\.00 in \d s$/)).toBeVisible();
  // Nothing is loaded anew by hand: Home looks again by itself.
  await page.goto("/home");
  await expect(heading(page)).toHaveText("Nothing needs you.");
  await expect(page.getByText(/^Shepley closed 1 case in /)).toBeVisible({
    timeout: 30_000,
  });
  await expect(
    page
      .getByRole("region", { name: /^How cases ended in / })
      .getByRole("definition"),
  ).toHaveText(["0", "0", "1", "0"]);
  await expect(menu.getByRole("link", { name: /waiting/ })).toHaveCount(0);
  await inspect(page, "/home with a closed case");
});

test("a stray Enter does not approve", async ({ page }) => {
  await withAsks(page);
  await approve(page).focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Space");
  await expect(
    page.getByText("Press Ctrl+Enter or ⌘+Enter to approve."),
  ).toBeVisible();
  await page.reload();
  await expect(approve(page)).toBeVisible();
  await expect(page.getByText(/^Refunding/)).toHaveCount(0);
});

test("the approve button names the action and amount", async ({ page }) => {
  await withAsks(page);
  await expect(approve(page)).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Approve", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Amount").fill("42.00");
  await expect(
    page.getByRole("button", { name: "Approve refund of $42.00" }),
  ).toBeVisible();
});

test("when the reply to a decision is lost, it says so and the buttons work again", async ({
  page,
}) => {
  await withAsks(page);
  let cut = true;
  await page.route("**/asks**", (route) =>
    cut && route.request().method() === "POST"
      ? route.abort()
      : route.fallback(),
  );
  await approve(page).click();
  await expect(page.getByRole("main").getByRole("alert")).toHaveText(noReply);
  await expect(approve(page)).not.toHaveAttribute("aria-disabled");
  cut = false;
  await approve(page).click();
  await expect(page.getByText(/^Refunding \$95\.00 in \d s$/)).toBeVisible();
});

test("undo within five seconds", async ({ page }) => {
  await withAsks(page);
  await approve(page).click();
  await expect(page.getByText(/^Refunding \$95\.00 in \d s$/)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Stopped. Nothing was refunded.")).toBeVisible();
  await expect(asks(page).first()).toHaveAccessibleName(
    /^You stopped this before it went out\. What should happen instead\?/,
    { timeout: 30_000 },
  );
  await page.goto("/shop/11201");
  await expect(page.getByText("Refunded")).toHaveCount(0);
});

test("an undo whose reply was lost says so, and leaves the next Undo open", async ({
  page,
}) => {
  await withAsks(page, 2);
  await asks(page).first().click();
  await expect(heading(page)).toHaveText("Refund $95.00 on order 11201?");
  await approve(page).click();
  await expect(
    page.getByRole("heading", { name: "Use this answer next time?" }),
  ).toBeFocused();

  // Only the undo gets no reply, and only once the next ask was approved.
  let lose = () => {};
  const lost = new Promise<void>((resolve) => {
    lose = resolve;
  });
  let undo = true;
  await page.route("**/asks**", async (route) => {
    if (!undo || route.request().method() !== "POST") return route.fallback();
    undo = false;
    await lost;
    await route.abort();
  });
  await page.getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => undo).toBe(false);
  await page.getByRole("button", { name: "Just this once" }).click();
  await expect(heading(page)).toHaveText("Refund $95.00 on order 11202?");
  await approve(page).click();
  await expect(
    page.getByRole("heading", { name: "Use this answer next time?" }),
  ).toBeFocused();

  lose();
  await expect(page.getByText(noReply)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click({ timeout: 3_000 });
  await expect(page.getByText("Stopped. Nothing was refunded.")).toBeVisible();
});

test("a sample case whose reply was lost says so, and the button works again", async ({
  page,
}) => {
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  let cut = true;
  await page.route("**/asks**", (route) =>
    cut && route.request().method() === "POST"
      ? route.abort()
      : route.fallback(),
  );
  const run = page.getByRole("button", { name: "Run a sample case" });
  await run.click();
  await expect(page.getByText(noReply)).toBeVisible();
  cut = false;
  await run.click();
  await expect(asks(page)).toHaveCount(1, { timeout: 30_000 });
});

test("a half-made change stays with its own ask", async ({ page, browser }) => {
  // On a wide /asks the longest-waiting ask sits beside the list, as an h2.
  const beside = (p: Page, order: number) =>
    p.getByRole("heading", {
      level: 2,
      name: `Refund $95.00 on order ${order}?`,
    });
  const owner = await withAsks(page, 2);
  await expect(beside(page, 11201)).toBeVisible();
  await page.getByRole("button", { name: "Change" }).click();
  await page.getByLabel("Amount").fill("50.00");
  await expect(
    page.getByRole("button", { name: "Approve refund of $50.00" }),
  ).toBeVisible();

  const other = await colleague(browser, owner, "approver");
  await other.goto("/asks");
  await expect(beside(other, 11201)).toBeVisible();
  await approve(other).click();
  await expect(other.getByText(/^Refunding \$95\.00 in \d s$/)).toBeVisible();

  // The other ask takes this one's place, as it was asked, not as edited here.
  await expect(beside(page, 11202)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByLabel("Amount")).toHaveCount(0);
  await expect(approve(page)).toBeVisible();
  await other.context().close();
});

test("a viewer sees the ask and no buttons", async ({ page, browser }) => {
  const owner = await withAsks(page);
  const viewer = await colleague(browser, owner, "viewer");
  await viewer.goto("/asks");
  await asks(viewer).first().click();
  await expect(heading(viewer)).toHaveText("Refund $95.00 on order 11201?");
  await expect(viewer.getByText("Only approvers can answer.")).toBeVisible();
  await expect(viewer.getByRole("main").getByRole("button")).toHaveCount(0);
  await inspect(viewer, "an ask, as a viewer");
  await viewer.context().close();
});

test("no axe violations in each state", async ({ page }) => {
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await expect(page.getByText("No asks yet.")).toBeVisible();
  await inspect(page, "first run");

  await page.getByRole("button", { name: "Run a sample case" }).click();
  await expect(asks(page)).toHaveCount(1, { timeout: 30_000 });
  await inspect(page, "an ask");
  await page.getByRole("button", { name: "Change" }).click();
  await inspect(page, "changing it");
  await page.getByRole("button", { name: "Decline" }).click();
  await inspect(page, "declining it");
  await page.getByRole("button", { name: "Cancel" }).click();

  await approve(page).click();
  await page.getByRole("button", { name: "Just this once" }).click();
  await expect(page.getByText("Nothing needs you.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0, {
    timeout: 15_000,
  });
  await inspect(page, "nothing waiting");
});

// Some screen readers never announce what appears in a region that was hidden.
test("an empty live region stays in the accessibility tree", async ({
  page,
}) => {
  await withAsks(page);
  await page.getByRole("button", { name: "Change" }).click();
  // The desk's status line, the sample button's note and the reply's limit.
  const empty = page.locator("main output:empty");
  await expect(empty).toHaveCount(3);
  for (const output of await empty.all())
    await expect(output).toHaveCSS("display", "block");
});
