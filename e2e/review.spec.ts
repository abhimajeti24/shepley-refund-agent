import type { Page } from "@playwright/test";
import pg from "pg";
import { expect, tabTo, tell, test } from "./fixtures";
import { inspect } from "./inspect";

// All reviewers share one shop, and the whole site shares five tries.
test.describe.configure({ mode: "serial", timeout: 120_000 });

// Made up. playwright.config.ts has their hash.
const USERNAME = "shepley-review";
const PASSWORD = "made-up-for-browser-tests";
const LINK = "For reviewers: sign in with a username and password";
const WRONG = "That name or password isn't right.";

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
const name = (page: Page) => main(page).getByLabel("Username");
const word = (page: Page) => main(page).getByLabel("Password");
const said = (page: Page) => main(page).getByRole("alert");
async function signIn(page: Page, password = PASSWORD, username = USERNAME) {
  await name(page).fill(username);
  await word(page).fill(password);
  await button(page, "Sign in").click();
}

test("from Sign in to a paid plan and back, the form by keyboard alone", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await tabTo(page, main(page).getByRole("link", { name: LINK }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/review$/);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Sign in with a username and password",
  );
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute(
    "content",
    "noindex",
  );
  await inspect(page, "/review");

  await tabTo(page, name(page));
  await page.keyboard.type(USERNAME);
  await page.keyboard.press("Tab");
  await expect(word(page)).toBeFocused();
  await page.keyboard.type("wrong");
  await page.keyboard.press("Enter");
  await expect(said(page)).toHaveText(WRONG);
  await expect(word(page)).toHaveAccessibleDescription(WRONG);
  await expect(name(page)).toHaveValue(USERNAME);
  await inspect(page, "/review with a message");
  await word(page).focus();
  await page.keyboard.press("ControlOrMeta+a");
  await page.keyboard.type(PASSWORD);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  await page.goto("/shop");
  await expect(page.getByRole("row")).toHaveCount(51);

  // Nothing here that a reviewer would be refused.
  await page.goto("/account");
  await expect(button(page, "Sign out")).toBeVisible();
  await expect(main(page)).toContainText("Review shop");
  await expect(main(page).getByText(/passkey|email/i)).toHaveCount(0);
  await inspect(page, "a reviewer on /account");

  await page.goto("/plan");
  await button(page, "Start Team").click();
  const pay = main(page).getByRole("link", { name: /^Pay at Razorpay/ });
  const id = (await pay.getAttribute("href"))?.split("/").at(-1) as string;
  await tell(id, {
    status: "active",
    current_end: Math.floor(Date.now() / 1_000) + 30 * 24 * 3_600,
  });
  await page.reload();
  const plan = main(page).getByRole("heading", { name: /^Current plan: / });
  await expect(plan).toHaveText("Current plan: Team");
  await button(page, "End Team").click();
  await button(page, "End it").click();
  await expect(main(page)).toContainText("and not charged again.");
});

test("each reason to wait or to try again is told as what it is", async ({
  page,
}) => {
  await page.goto("/review");
  const api = "**/api/auth/sign-in/review";
  const ours =
    "You weren't signed in. The problem is on our side, not your password. Try again.";
  for (const [answer, message] of [
    [
      { status: 429, json: { code: "WAIT" } },
      "Too many tries. Wait 15 minutes, then try again.",
    ],
    [
      { status: 429, json: { message: "Too many requests." } },
      "Too many tries. Wait a minute, then try again.",
    ],
    [{ status: 500, json: { error: "internal" } }, ours],
    [null, ours],
  ] as const) {
    await page.route(api, (route) =>
      answer ? route.fulfill(answer) : route.abort(),
    );
    await signIn(page, "wrong");
    await expect(said(page)).toHaveText(message);
    await page.unroute(api);
  }
  // Too long to be right, so it is not asked whose fault it is.
  await signIn(page, "x".repeat(201));
  await expect(said(page)).toHaveText(WRONG);
  await expect(page).toHaveURL(/\/review$/);
});

test("a space that came along with the name or the password does no harm", async ({
  page,
}) => {
  await page.goto("/review");
  await signIn(page, `${PASSWORD} `, ` ${USERNAME} `);
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
});

test("someone who opened a guest shop first gets from there to the reviewers' shop", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await button(page, "Open a guest shop").click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await main(page).getByRole("link", { name: LINK }).click();
  await expect(page).toHaveURL(/\/review$/);
  await expect(main(page)).toContainText("Signing in here leaves it.");
  await inspect(page, "a guest on /review");
  await signIn(page);
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  await expect(page.getByRole("banner")).toContainText("Review shop");
  await expect(page.getByText("Guest shop.")).toHaveCount(0);
});

test("signed in a day ago, a reviewer does it once more and comes back to delete the shop", async ({
  page,
}) => {
  await page.goto("/sign-in?next=%2Faccount");
  await main(page).getByRole("link", { name: LINK }).click();
  await expect(page).toHaveURL(/\/review\?next=%2Faccount$/);
  await signIn(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 30_000 });

  const owner = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await owner.connect();
  await owner.query(
    "update auth.session set created_at = $1 where user_id = 'review'",
    [new Date(Date.now() - 25 * 3_600_000)],
  );
  await owner.end();
  await page.reload();
  // No link by mail can reach a reviewer, so this leads to their own form.
  await main(page).getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/review\?next=%2Faccount$/);
  await signIn(page);
  await expect(page).toHaveURL(/\/account$/, { timeout: 30_000 });

  await main(page).getByRole("textbox").fill("Review shop");
  await button(page, "Delete everything").click();
  await expect(page).toHaveURL(/3100\/$/, { timeout: 30_000 });
  await page.goto("/asks");
  await expect(page).toHaveURL(/\/sign-in\?next=/);
});
