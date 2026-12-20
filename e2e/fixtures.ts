import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { test as base, expect, type Page } from "@playwright/test";

export { expect };

/** A signed-in admin with a full sample shop, made once by account.setup.ts. */
export const ACCOUNT = ".local/e2e-account.json";

export const newEmail = () => `person-${randomUUID()}@example.com`;

/**
 * Rate limits count per internet address, so each test comes from its own.
 * Every page also fails its test on a policy violation, a crash or a
 * difference between what the server and the browser rendered.
 */
export const test = base.extend({
  extraHTTPHeaders: async ({ browserName: _ }, use) =>
    use({
      "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    }),
  page: async ({ page }, use) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("console", (m) => {
      if (/content.security.policy|hydrat/i.test(m.text()))
        problems.push(m.text());
    });
    await use(page);
    expect(problems).toEqual([]);
  },
});

export async function linkFor(email: string): Promise<string> {
  const file = process.env.MAIL_FILE as string;
  const mails = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { to: string; text: string });
  const url = mails
    .findLast((mail) => mail.to === email)
    ?.text.match(/https?:\S+/)?.[0];
  if (!url) throw new Error(`no link was mailed to ${email}`);
  return url;
}

export async function askForLink(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeFocused();
}

/** Opens the mailed link and presses its button, as a person would. */
export async function followLink(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Sign in to Shepley" }).click();
}

/** Signs in from scratch. Ends on the welcome screen, since a new person has no workspace. */
export async function signInAsNewPerson(page: Page, email = newEmail()) {
  await page.goto("/sign-in");
  await askForLink(page, email);
  await followLink(page, await linkFor(email));
  await expect(page).toHaveURL(/\/welcome$/);
  return email;
}

export async function nameWorkspace(page: Page, name = "Tarn & Field") {
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/shop$/, { timeout: 30_000 });
}
