import type { Page } from "@playwright/test";
import { colleague, expect, test, withAsks } from "./fixtures";
import { inspect } from "./inspect";

// Each test makes its own shop and plays a sample case through it.
test.describe.configure({ timeout: 120_000 });

const filters = (page: Page) =>
  page.getByRole("navigation", { name: "Filter by state" });
const priya = (page: Page) => page.getByRole("link", { name: /Priya N\./ });

test("the timeline tells the sample case in order", async ({ page }) => {
  await withAsks(page);
  await page.getByRole("button", { name: "Approve refund of $84.00" }).click();
  // The approval moves the screen on; wait for it, then for the action.
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeHidden({
    timeout: 20_000,
  });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Cases" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cases");
  await priya(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Tent arrived torn",
  );
  await expect(
    page.getByText("Sample case. The model's answers are scripted"),
  ).toBeVisible();
  // A case still running refreshes itself, so this waits for the refund.
  await expect(
    page.getByRole("list", { name: "What happened" }).getByRole("listitem"),
  ).toHaveText(
    [
      /^The model answered/,
      /^Looked up the customer's orders/,
      /^The model answered/,
      /^Looked up order \d+/,
      /^The model answered/,
      /^Proposed a refund of \$84\.00 under 4\.1/,
      /^Asked: the parcel was late/,
      /^You approved/,
      /^Refunded \$84\.00/,
    ],
    { timeout: 20_000 },
  );
  await expect(page.getByText("Model cost $0.00")).toBeVisible();
  await inspect(page, "a case and its timeline");
});

test("filters stay in the URL", async ({ page }) => {
  await withAsks(page);
  await page.goto("/cases");
  await filters(page).getByRole("link", { name: "Waiting" }).click();
  await expect(page).toHaveURL(/\/cases\?state=waiting$/);
  await expect(priya(page)).toBeVisible();
  await filters(page).getByRole("link", { name: "Closed" }).click();
  await expect(page).toHaveURL(/\/cases\?state=closed$/);
  await expect(page.getByText("No closed cases.")).toBeVisible();
  await page.reload();
  await expect(
    filters(page).getByRole("link", { name: "Closed" }),
  ).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page).toHaveURL(/\/cases\?state=waiting$/);
  await expect(priya(page)).toBeVisible();
  await inspect(page, "cases, filtered");
});

test("only admins see Stop all runs", async ({ page, browser }) => {
  const owner = await withAsks(page, 0);
  const approver = await colleague(browser, owner, "approver");
  await approver.goto("/cases");
  await expect(approver.getByRole("heading", { level: 1 })).toHaveText("Cases");
  await expect(approver.getByRole("button", { name: /runs/i })).toHaveCount(0);

  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(
    page.getByRole("button", { name: "Runs stopped. Resume" }),
  ).toBeVisible();
  await approver.reload();
  await expect(approver.getByText("Runs are stopped.")).toBeVisible();
  await expect(approver.getByRole("button", { name: /runs/i })).toHaveCount(0);
  await inspect(page, "runs stopped, as an admin");

  await page.getByRole("button", { name: "Runs stopped. Resume" }).click();
  await expect(
    page.getByRole("button", { name: "Stop all runs" }),
  ).toBeVisible();
  await approver.reload();
  await expect(approver.getByText("Runs are stopped.")).toHaveCount(0);
});
