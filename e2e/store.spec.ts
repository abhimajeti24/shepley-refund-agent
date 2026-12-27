import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { expect, newEmail, signInAsNewPerson, tabTo, test } from "./fixtures";
import { inspect } from "./inspect";

/** Runs `pnpm invite` with these words, without pnpm. */
async function invite(...words: string[]) {
  const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
  const [, ...given] = scripts.invite.split(" ");
  await promisify(execFile)(process.execPath, [...given, ...words]);
}
/** One store has one workspace, and each test needs its own. */
const newStore = () => `example-store-${randomUUID()}.myshopify.com`;
/** Someone signed in who is invited for a store of their own, on the welcome screen. */
async function invited(page: Page, role = "admin") {
  const [email, store] = [newEmail(), newStore()];
  await invite(email, "--store", store, "--role", role);
  await signInAsNewPerson(page, email);
  return { email, store };
}
const main = (page: Page) => page.getByRole("main");

test.describe("on a phone, by keyboard alone", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("someone invited for a store opens its workspace, and nothing made up is in it", async ({
    page,
  }) => {
    const { email, store } = await invited(page);
    await expect(page).toHaveTitle(/^Open your workspace/);
    await expect(
      page.getByRole("heading", { name: "Open your workspace", level: 1 }),
    ).toBeVisible();
    await expect(main(page)).toContainText(
      `You are invited to work on the tickets of ${store}.`,
    );
    await expect(main(page)).toContainText(`Signed in as ${email}`);
    await expect(
      page.getByRole("button", { name: "Delete this account" }),
    ).toBeVisible();
    await expect(page.getByLabel("Workspace name")).toHaveCount(0);
    await inspect(page, "welcome, for a store");

    await tabTo(page, page.getByRole("button", { name: "Open workspace" }));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/asks$/);

    const menu = page.getByRole("navigation", { name: "Main" });
    for (const [name, path, said] of [
      ["Asks", "/asks", "When a case needs a person, it waits here."],
      ["Cases", "/cases", "No cases yet."],
      [
        "Orders",
        "/shop",
        `This workspace is for ${store}. The store isn't connected yet.`,
      ],
    ]) {
      await tabTo(page, menu.getByRole("link", { name }));
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
      await expect(main(page)).toContainText(said);
      await expect(page.getByText(/sample|Tarn/i)).toHaveCount(0);
      await expect(page.getByRole("row")).toHaveCount(0);
      await inspect(page, `${name} of a store`);
    }
    // No order of the sample shop is there under its number either.
    expect((await page.goto("/shop/10482"))?.status()).toBe(404);
    await page.goto("/welcome");
    await expect(page).toHaveURL(/\/asks$/);
  });
});

test("someone invited for a store while they name a workspace gets the button", async ({
  page,
}) => {
  const [email, store] = [await signInAsNewPerson(page), newStore()];
  await page.getByLabel("Workspace name").fill("Tarn");
  await invite(email, "--store", store, "--role", "admin");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(main(page)).toContainText(
    `You are invited to work on the tickets of ${store}.`,
  );
  await page.getByRole("button", { name: "Open workspace" }).click();
  await expect(page).toHaveURL(/\/asks$/);
});

test("the button works before any script has loaded", async ({
  page,
  browser,
}) => {
  const { store } = await invited(page, "viewer");
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: await page.context().storageState(),
  });
  const bare = await context.newPage();
  await bare.goto("/welcome");
  await bare.getByRole("button", { name: "Open workspace" }).click();
  await expect(bare).toHaveURL(/\/asks$/);
  await context.close();
  // Asks itself needs scripts to show more than that it loads.
  await page.goto("/asks");
  await expect(main(page)).toContainText("No asks yet.");
  await expect(main(page)).not.toContainText("sample");
  await page.goto("/shop");
  await expect(main(page)).toContainText(store);
});
