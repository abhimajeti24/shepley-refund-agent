import { createHmac } from "node:crypto";
import { readFile } from "node:fs/promises";
import { get, type IncomingMessage } from "node:http";
import type { Page } from "@playwright/test";
import pg from "pg";
import {
  ACCOUNT,
  expect,
  nameWorkspace,
  signedInADayAgo,
  signInAsNewPerson,
  tell,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test makes a person of its own, who is gone after it.
test.describe.configure({ timeout: 120_000 });

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const part = (page: Page) =>
  main(page).getByRole("region", { name: "Leave", exact: true });
const field = (page: Page) => part(page).getByRole("textbox");
const signedIn = async (page: Page) =>
  (await (await page.request.get("/api/auth/get-session")).json()) !== null;

const WARNING =
  "Its orders, cases, answers, keys and settings are deleted, and so is your sign-in. Anyone else in the workspace loses it too, and keeps their account. This can’t be undone.";
const WRONG =
  "That isn't the workspace's name, so nothing was deleted. Capital letters count.";
const LOST =
  "No reply came back, so this may or may not have gone through. Reload the page to see.";

/** Presses Tab until this has the focus, as someone without a mouse would. */
async function tabTo(page: Page, target: ReturnType<typeof button>) {
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab never got there");
}
/** The front page, and nobody signed in. Back shows nothing of what was. */
async function isGone(page: Page) {
  await expect(heading(page)).toHaveText("It asks once.");
  await expect(page).toHaveURL("/");
  expect(await signedIn(page)).toBe(false);
  await page.goBack();
  await expect(page).toHaveURL(/\/sign-in(\?|$)/);
}

test("takes the data along, then deletes everything, by keyboard on a small phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page, "Tarn &  Field");
  await button(page, "Run a sample case").click();
  const ask = page.getByRole("navigation", { name: "Asks" }).getByRole("link");
  await expect(ask).toHaveCount(1, { timeout: 30_000 });
  await page.goto("/account");

  await tabTo(page, page.getByRole("link", { name: "Download your data" }));
  const coming = page.waitForEvent("download");
  await page.keyboard.press("Enter");
  const download = await coming;
  expect(await download.failure()).toBeNull();
  expect(download.suggestedFilename()).toMatch(
    /^shepley-export-\d{4}-\d\d-\d\d\.json$/,
  );
  const file = JSON.parse(await readFile(await download.path(), "utf8"));
  expect(file.workspace).toBe("Tarn &  Field");
  expect(file.cases).toHaveLength(1);
  expect(file.cases[0]).toMatchObject({
    state: "waiting",
    proposals: [{ action: "refund", amountCents: 9500, by: "Shepley" }],
    asks: [{ rule: "late_parcel", decision: null }],
    done: null,
  });
  await expect(page).toHaveURL(/\/account$/);

  await expect(field(page)).toHaveAccessibleName(
    "Type the workspace’s name to delete it: Tarn & Field",
  );
  await expect(button(page, "Delete everything")).toHaveAccessibleDescription(
    WARNING,
  );
  await inspect(page, "the part that deletes");
  await page.setViewportSize({ width: 375, height: 700 });
  await tabTo(page, field(page));
  await page.keyboard.type("tarn & field");
  await page.keyboard.press("Tab");
  await expect(button(page, "Delete everything")).toBeFocused();
  await page.keyboard.press("Enter");
  // Back in the field, with what was typed still there to look at.
  await expect(part(page).getByRole("alert")).toHaveText(WRONG);
  await expect(field(page)).toBeFocused();
  await expect(field(page)).toHaveValue("tarn & field");
  await expect(field(page)).toHaveAccessibleDescription(WRONG);
  await inspect(page, "a wrong name");
  expect(await signedIn(page)).toBe(true);

  await page.keyboard.press("Control+A");
  await page.keyboard.type(" Tarn &  Field ");
  await page.keyboard.press("Enter");
  await isGone(page);

  // The same address is someone new, who has nothing.
  await signInAsNewPerson(page, email);
  await expect(heading(page)).toHaveText("Name your workspace");
});

test("a workspace on Team is deleted, and Razorpay is told to cancel", async ({
  page,
  baseURL,
}) => {
  // The rest of a deletion waits a minute for the runs to end.
  test.setTimeout(180_000);
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto("/plan");
  await button(page, "Start Team").click();
  const link = main(page).getByRole("link", { name: /^Pay at Razorpay/ });
  const id = (await link.getAttribute("href"))?.split("/").at(-1) as string;

  // It is paid in a tab that nobody comes back from. Razorpay knocks, with no
  // cookie and as a program does.
  await tell(id, {
    status: "active",
    current_end: Math.floor(Date.now() / 1_000) + 30 * 24 * 3_600,
  });
  const knock = (body: string) =>
    fetch(`${baseURL}/api/billing/razorpay`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-razorpay-signature": createHmac(
          "sha256",
          process.env.RAZORPAY_WEBHOOK_SECRET as string,
        )
          .update(body)
          .digest("hex"),
      },
      body,
    });
  const event = JSON.stringify({
    event: "subscription.activated",
    payload: { subscription: { entity: { id, status: "active" } } },
    created_at: Math.floor(Date.now() / 1_000),
  });
  const tooLarge = await knock(event.padEnd(200_000, " "));
  expect(tooLarge.status).toBe(400);
  expect(tooLarge.headers.get("connection")).toBe("close");
  const taken = await knock(event);
  expect(await taken.json()).toEqual({ ok: true });

  // This page asks nobody: it knows from the knock.
  await page.goto("/account");
  await expect(part(page)).toContainText("Team ends at once too.");
  await field(page).fill("Tarn & Field");
  await button(page, "Delete everything").click();
  await isGone(page);
  await expect
    .poll(async () => (await tell(id)).status, { timeout: 100_000 })
    .toBe("cancelled");
  const { calls } = await tell(id);
  expect(calls.filter((call) => call !== "read")).toEqual([
    "create",
    "cancel now",
  ]);
});

test("without a workspace, the account goes after one more question", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 700 });
  const email = await signInAsNewPerson(page);
  await expect(main(page).getByText("Don’t want a workspace?")).toBeVisible();
  await tabTo(page, button(page, "Delete this account"));
  await page.keyboard.press("Enter");
  await expect(button(page, "Keep it")).toBeFocused();
  await expect(button(page, "Keep it")).toHaveAccessibleDescription(
    "Your sign-in is deleted. This can’t be undone.",
  );
  await inspect(page, "about to delete an account");
  await page.keyboard.press("Enter");
  await expect(button(page, "Delete this account")).toBeFocused();
  expect(await signedIn(page)).toBe(true);

  await page.keyboard.press("Enter");
  await expect(button(page, "Keep it")).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(button(page, "Delete it")).toBeFocused();
  await page.keyboard.press("Enter");
  await isGone(page);
  await signInAsNewPerson(page, email);
});

test("a workspace made in another tab is not deleted from here", async ({
  page,
  context,
}) => {
  await signInAsNewPerson(page);
  await button(page, "Delete this account").click();
  const other = await context.newPage();
  await other.goto("/welcome");
  await nameWorkspace(other);
  await button(page, "Delete it").click();
  await expect(main(page).getByRole("alert").last()).toHaveText(
    "This changed since you opened the page, so this press deleted nothing. Reload the page.",
  );
  await page.reload();
  await expect(page).toHaveURL(/\/asks$/);
});

test("a sign-in from a day ago signs in again first, and comes back", async ({
  page,
}) => {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  // The form was open before the day was over.
  await page.goto("/account");
  await signedInADayAgo(email);
  await field(page).fill("Tarn & Field");
  await button(page, "Delete everything").click();
  const said = part(page).getByRole("alert").last();
  await expect(said).toContainText(
    "To delete it, sign in again. It has been more than a day.",
  );
  await expect(said).toBeFocused();
  await inspect(page, "a form left open for a day");
  await page.reload();
  await expect(field(page)).toHaveCount(0);
  await inspect(page, "a sign-in from a day ago");
  await part(page).getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Faccount&again=1$/);
});

test("a lost reply says so, and a press after it tells the truth", async ({
  page,
}) => {
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto("/account");
  // It goes through, and the answer is lost on the way back.
  await page.route("**/account", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch({ maxRedirects: 0 });
    await route.abort();
  });
  await field(page).fill("Tarn & Field");
  await button(page, "Delete everything").click();
  await expect(part(page).getByRole("alert").last()).toHaveText(LOST);
  await page.unroute("**/account");
  await button(page, "Delete everything").click();
  await isGone(page);
});

test("before scripts run, nothing typed can be sent", async ({ browser }) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: ACCOUNT,
  });
  const bare = await context.newPage();
  await bare.goto("/account");
  await expect(button(bare, "Delete everything")).toBeDisabled();
  await context.close();
});

test("a workspace deleted while it is downloaded: the download fails", async ({
  page,
  baseURL,
}) => {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  const { rows } = await db.query<{ id: string }>(
    `select m.organization_id as id from auth.member m
     join auth."user" u on u.id = m.user_id where u.email = $1`,
    [email],
  );
  // Far more than fits on the way, so that the server has to wait.
  await db.query(
    `insert into cases (workspace_id, id, from_email, subject, message, state)
     select $1, 'big_' || $1 || n, 'kim@example.com', 'Hat', repeat('Torn. ', 15000), 'closed'
     from generate_series(1, 1000) n`,
    [rows[0].id],
  );
  const cookie = (await page.context().cookies())
    .map(({ name, value }) => `${name}=${value}`)
    .join("; ");
  const res = await new Promise<IncomingMessage>((resolve, reject) =>
    get(`${baseURL}/api/export`, { headers: { cookie } }, resolve).on(
      "error",
      reject,
    ),
  );
  expect(res.statusCode).toBe(200);
  expect(res.headers).toMatchObject({
    "content-type": "application/json",
    "content-disposition": expect.stringMatching(/^attachment; filename=/),
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });
  // Nothing is taken until the workspace is gone.
  await db.query("delete from auth.organization where id = $1", [rows[0].id]);
  await db.end();
  let taken = 0;
  await expect(
    (async () => {
      for await (const chunk of res) taken += chunk.length;
    })(),
  ).rejects.toThrow("aborted");
  // All of it would have been 90 MB.
  expect(taken).toBeLessThan(60_000_000);
  expect(res.complete).toBe(false);
});
