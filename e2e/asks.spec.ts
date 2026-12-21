import { randomInt } from "node:crypto";
import type { Browser, Page } from "@playwright/test";
import pg from "pg";
import { expect, nameWorkspace, signInAsNewPerson, test } from "./fixtures";
import { inspect } from "./inspect";

// Each test makes its own shop and plays sample cases through it.
test.describe.configure({ timeout: 120_000 });

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const asks = (page: Page) =>
  page.getByRole("navigation", { name: "Asks" }).getByRole("link");
const approve = (page: Page) =>
  page.getByRole("button", { name: "Approve refund of $84.00" });

/** A new shop on the Asks screen, with this many sample asks waiting. */
async function withAsks(page: Page, count = 1) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  for (let i = 0; i < count; i++) {
    await page.getByRole("button", { name: "Run a sample case" }).click();
    await expect(asks(page)).toHaveCount(i + 1, { timeout: 30_000 });
  }
  return email;
}

/** Someone else, signed in from their own address, added to `owner`'s shop. */
async function colleague(browser: Browser, owner: string, role: string) {
  const context = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": `10.9.${randomInt(256)}.7` },
  });
  const page = await context.newPage();
  const email = await signInAsNewPerson(page);
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  await db.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     select 'm_' || u.id, m.organization_id, u.id, $3, now()
     from auth."user" u, auth.member m join auth."user" o on o.id = m.user_id
     where u.email = $1 and o.email = $2`,
    [email, owner, role],
  );
  await db.end();
  return page;
}

test("answer the sample ask with the keyboard", async ({ page }) => {
  await withAsks(page, 2);
  const [first, second] = [asks(page).nth(0), asks(page).nth(1)];
  await expect(first).toHaveAccessibleName(/order 11201/);
  await page.keyboard.press("j");
  await expect(second).toBeFocused();
  await page.keyboard.press("k");
  await expect(first).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(heading(page)).toHaveText("Refund $84.00 on order 11201?");
  await expect(heading(page)).toBeFocused();

  await page.keyboard.press("Control+Enter");
  await expect(page.getByText(/^Refunding \$84\.00 in \d s$/)).toBeVisible();
  await expect(heading(page)).toHaveText("Refund $84.00 on order 11202?");
  await expect(heading(page)).toBeFocused();

  await page.keyboard.press("d");
  await expect(page.getByLabel("Why not?")).toBeFocused();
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

test("undo within five seconds", async ({ page }) => {
  await withAsks(page);
  await approve(page).click();
  await expect(page.getByText(/^Refunding \$84\.00 in \d s$/)).toBeVisible();
  await page.getByRole("button", { name: "Undo" }).click();
  await expect(page.getByText("Stopped. Nothing was refunded.")).toBeVisible();
  await expect(asks(page).first()).toHaveAccessibleName(
    /^You stopped this before it went out\. What should happen instead\?/,
    { timeout: 30_000 },
  );
  await page.goto("/shop/11201");
  await expect(page.getByText("Refunded")).toHaveCount(0);
});

test("a viewer sees the ask and no buttons", async ({ page, browser }) => {
  const owner = await withAsks(page);
  const viewer = await colleague(browser, owner, "viewer");
  await viewer.goto("/asks");
  await asks(viewer).first().click();
  await expect(heading(viewer)).toHaveText("Refund $84.00 on order 11201?");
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
  await expect(page.getByText("Nothing needs you.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toHaveCount(0, {
    timeout: 15_000,
  });
  await inspect(page, "nothing waiting");
});
