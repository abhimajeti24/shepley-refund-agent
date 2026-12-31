import type { Page } from "@playwright/test";
import {
  askForLink,
  changePlan,
  colleague,
  expect,
  followLink,
  linkFor,
  nameWorkspace,
  openCases,
  setRole,
  signedInADayAgo,
  signInAsNewPerson,
  tell,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test has its own shop, and with it its own subscription.
test.describe.configure({ timeout: 120_000 });

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
const link = (page: Page) =>
  main(page).getByRole("link", { name: /^Pay at Razorpay/ });
const plan = (page: Page) =>
  main(page).getByRole("heading", { name: /^Current plan: / });
const team = (page: Page) =>
  main(page).getByRole("region", { name: "Team", exact: true });
const teamHeading = (page: Page) =>
  main(page).getByRole("heading", { name: "Team", exact: true });
/** What Razorpay said of Team. */
const state = (page: Page) => team(page).getByRole("status").first();
const said = (page: Page) => team(page).getByRole("alert");

const UNPAID = "Team isn't paid yet, so the plan is Sandbox.";
const CARD =
  "The way to pay is set up at Razorpay, but the first payment isn't taken yet. The plan is Sandbox until it is.";
const PAID =
  /^Paid until \d+ \w+ \d{4} \(UTC\), then charged again each month\.$/;
const ENDS =
  /^Paid until \d+ \w+ \d{4} \(UTC\), and not charged again\. After that the plan is Sandbox, and Team can be started again\.$/;
const SILENT =
  /^Razorpay didn't answer\. This is what it said on \d+ \w+, \d\d:\d\d \(UTC\)\./;
const NOT_THROUGH = "It didn't go through, as far as we know. Press again.";
const LOST =
  "No reply came back, so this may or may not have gone through. Reload the page to see.";
const ELSEWHERE =
  "You are signed in to another workspace now. Reload the page to see its plan.";
const OLD = "To change the plan, sign in again. It has been more than a day.";

async function newShop(page: Page) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto("/plan");
  return email;
}
/** Starts Team without paying. Gives the subscription's id. */
async function startTeam(page: Page) {
  await button(page, "Start Team").click();
  await expect(state(page)).toHaveText(UNPAID);
  const to = (await link(page).getAttribute("href")) as string;
  expect(to).toMatch(/^http:\/\/localhost:3101\/pay\/sub_\w+$/);
  return to.split("/").at(-1) as string;
}
const inAMonth = () => Math.floor(Date.now() / 1_000) + 30 * 24 * 3_600;
/** A shop on Team. */
async function onTeam(page: Page) {
  const email = await newShop(page);
  const id = await startTeam(page);
  await tell(id, { status: "active", current_end: inAMonth() });
  await page.reload();
  await expect(state(page)).toHaveText(PAID);
  return { email, id };
}
/** What a browser says when a person leaves the tab, and when they return. */
const turn = (page: Page, to: "hidden" | "visible") =>
  page.evaluate((to) => {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => to,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }, to);
/** Counts what the page sends at a press. */
function countSent(page: Page) {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) sent.push(r.url());
  });
  return sent;
}

test("an admin starts Team, pays at Razorpay, comes back, and ends it", async ({
  page,
  context,
}) => {
  await page.clock.install();
  const outside: string[] = [];
  page.on("request", (r) => {
    if (!r.url().startsWith("http://localhost:3100/")) outside.push(r.url());
  });
  await newShop(page);
  await expect(main(page)).toContainText(
    "This is a test. Razorpay runs in test mode, and no money moves.",
  );
  await expect(plan(page)).toHaveText("Current plan: Sandbox");
  await expect(page.getByRole("meter")).toHaveAccessibleName(
    /^0 of 50 cases used in \w+ \(UTC\)$/,
  );
  await expect(state(page)).toHaveText("");
  await inspect(page, "Sandbox");

  const id = await startTeam(page);
  await expect(teamHeading(page)).toBeFocused();
  await expect(link(page)).toHaveAccessibleName(
    "Pay at Razorpay (opens in a new tab)",
  );
  await expect(link(page)).toHaveAttribute("target", "_blank");
  await expect(link(page)).toHaveAttribute("rel", "noopener noreferrer");
  await expect(team(page)).toContainText("4718 6091 0820 4366");
  await inspect(page, "not paid");

  const opened = context.waitForEvent("page");
  await link(page).click();
  const there = await opened;
  await there.getByRole("button", { name: "Pay" }).click();
  await expect(there.getByRole("heading")).toHaveText("Payment went through");
  await there.close();

  // Seen again too soon, nothing is asked. Later it is, once, and by itself.
  await turn(page, "hidden");
  const before = (await tell(id)).calls.length;
  await turn(page, "visible");
  await page.waitForTimeout(500);
  expect((await tell(id)).calls).toHaveLength(before);
  await turn(page, "hidden");
  await page.clock.fastForward(5_000);
  await turn(page, "visible");
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(state(page)).toHaveText(PAID);
  await expect(page.getByRole("meter")).toHaveAccessibleName(/^0 of 250 cases/);
  expect((await tell(id)).calls).toHaveLength(before + 1);
  await expect(link(page)).toHaveCount(0);
  // The link had the focus, and is gone.
  await expect(teamHeading(page)).toBeFocused();
  await inspect(page, "Team");
  // A page left open asks for nothing.
  await page.clock.fastForward(3_600_000);
  await page.waitForTimeout(500);
  expect((await tell(id)).calls).toHaveLength(before + 1);

  // The account's page knows it.
  await page.goto("/account");
  await expect(main(page)).toContainText("Team ends at once too.");
  await page.goto("/plan");

  await button(page, "End Team").click();
  await expect(button(page, "Not now")).toBeFocused();
  await inspect(page, "about to end Team");
  await button(page, "Not now").click();
  await expect(button(page, "End Team")).toBeFocused();
  await button(page, "End Team").click();
  await button(page, "End it").click();
  await expect(state(page)).toHaveText(ENDS);
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(teamHeading(page)).toBeFocused();
  await expect(team(page).getByRole("button")).toHaveCount(0);
  await inspect(page, "Team that ends");
  // The stand-in was asked, and nobody else can have been.
  expect((await tell(id)).calls.filter((c) => c !== "read")).toEqual([
    "create",
    "cancel at_end",
  ]);

  // Its last day.
  await tell(id, { status: "cancelled" });
  await page.reload();
  await expect(plan(page)).toHaveText("Current plan: Sandbox");
  await expect(state(page)).toHaveText("");
  expect(await startTeam(page)).not.toBe(id);

  expect(outside).toEqual([]);
  const policy = (await page.reload())?.headers()["content-security-policy"];
  expect(policy).toContain("default-src 'self'");
  expect(policy).not.toMatch(/https?:|\*/);
});

test("someone who doesn't pay stays on Sandbox, and the link is dead", async ({
  page,
}) => {
  await newShop(page);
  const id = await startTeam(page);
  await button(page, "Ask again").click();
  await expect(team(page)).toContainText("Razorpay says it isn't paid yet.");
  await expect(button(page, "Ask again")).toBeFocused();
  await button(page, "Stay on Sandbox").click();
  await expect(button(page, "Start Team")).toBeVisible();
  await expect(teamHeading(page)).toBeFocused();
  await expect(link(page)).toHaveCount(0);
  expect((await tell(id)).status).toBe("cancelled");
});

test("while Razorpay takes its time, the rest is there", async ({ page }) => {
  const { id } = await onTeam(page);
  await tell(id, { answers: "waits" });
  // Not when the time for an answer is over.
  await page.goto("/plan", { waitUntil: "commit", timeout: 5_000 });
  await expect(state(page)).toHaveText("Asking Razorpay…");
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(page.getByRole("meter")).toBeVisible();
  await expect(team(page).getByRole("button")).toHaveCount(0);
  await inspect(page, "asking");
  // Nobody waits for longer than 8 seconds.
  await expect(state(page)).toHaveText(SILENT, { timeout: 12_000 });
  await expect(state(page)).toContainText("Paid until");
  await expect(plan(page)).toHaveText("Current plan: Team");
  await inspect(page, "no answer");

  // What was there stays until there is something new.
  await button(page, "Ask again").click();
  await expect(button(page, "Asking Razorpay…")).toBeFocused();
  await expect(state(page)).toHaveText(SILENT);
  await tell(id, { answers: "breaks" });
  await expect(team(page)).toContainText("Still no answer.");
  await expect(button(page, "Ask again")).toBeFocused();
  await tell(id, { answers: "yes" });
  await button(page, "Ask again").click();
  await expect(state(page)).toHaveText(PAID);
  await expect(button(page, "Ask again")).toHaveCount(0);
  await expect(teamHeading(page)).toBeFocused();
});

test("an end that nobody confirmed is not promised, and can be asked for again", async ({
  page,
}) => {
  const { id } = await onTeam(page);
  const end = async (first: string) => {
    await button(page, first).click();
    await button(page, "End it").click();
  };
  // Not even reached.
  await tell(id, { answers: "breaks" });
  await end("End Team");
  await expect(said(page)).toHaveText(NOT_THROUGH);
  await expect(state(page)).toHaveText(SILENT);
  await inspect(page, "an end that did not go through");
  await tell(id, { answers: "yes" });
  await page.reload();
  await expect(state(page)).toHaveText(PAID);

  // Done, and the answer lost.
  await tell(id, { loses: true });
  await end("End Team");
  await expect(state(page)).toHaveText(
    /^Paid until .* \(UTC\)\. We asked Razorpay to end Team, but it didn't confirm\. Until it does, Team can be charged again, so ask again to end it\.$/,
  );
  // The page says it, and not a second time.
  await expect(said(page)).toHaveCount(0);
  await inspect(page, "an end nobody confirmed");

  // A no takes the state away in which it was pressed, and is told all the same.
  await tell(id, { refuses: true });
  await end("Ask again to end Team");
  await expect(state(page)).toHaveText(PAID);
  await expect(said(page)).toHaveText(NOT_THROUGH);
  await expect(teamHeading(page)).toBeFocused();
  await inspect(page, "an end that Razorpay refused");
  // The next press takes it away, and so does news.
  await end("End Team");
  await expect(state(page)).toHaveText(ENDS);
  await expect(said(page)).toHaveCount(0);
});

test("a press that failed is told until it is no longer true", async ({
  page,
}) => {
  const { id } = await onTeam(page);
  await tell(id, { status: "halted" });
  await page.reload();
  // The old one is cancelled, and no new one is made.
  await tell(id, { loses: true });
  await button(page, "Start Team").click();
  await expect(state(page)).toHaveText("");
  await expect(said(page)).toHaveText(NOT_THROUGH);
  await expect(button(page, "Start Team")).toBeVisible();
  await inspect(page, "a start that did not go through");

  const next = await startTeam(page);
  await expect(said(page)).toHaveCount(0);
  await tell(next, { answers: "breaks" });
  await button(page, "Stay on Sandbox").click();
  await expect(said(page)).toHaveText(NOT_THROUGH);
  await tell(next, { answers: "yes", status: "expired" });
  await button(page, "Ask again").click();
  await expect(state(page)).toHaveText("");
  await expect(said(page)).toHaveCount(0);
});

test("a failed press is not told beside a payment that came after it", async ({
  page,
}) => {
  await newShop(page);
  const id = await startTeam(page);
  for (const [status, words] of [
    ["authenticated", CARD],
    ["active", PAID],
  ] as const) {
    await tell(id, { status: "created", answers: "yes" });
    await page.reload();
    await expect(state(page)).toHaveText(UNPAID);
    await tell(id, { answers: "breaks" });
    await button(page, "Stay on Sandbox").click();
    await expect(state(page)).toHaveText(SILENT);
    await expect(said(page)).toHaveText(NOT_THROUGH);
    // The same state, and it is still told.
    await tell(id, { answers: "yes" });
    await button(page, "Ask again").click();
    await expect(state(page)).toHaveText(UNPAID);
    await expect(said(page)).toHaveText(NOT_THROUGH);
    await tell(id, { status, current_end: inAMonth() });
    await button(page, "Ask again").click();
    await expect(state(page)).toHaveText(words);
    await expect(said(page)).toHaveCount(0);
  }
});

test("the card is given, and the first payment takes its time", async ({
  page,
}) => {
  await newShop(page);
  const id = await startTeam(page);
  await tell(id, { status: "authenticated" });
  await button(page, "Ask again").click();
  await expect(state(page)).toHaveText(CARD);
  await expect(link(page)).toHaveCount(0);
  await expect(team(page)).not.toContainText("Razorpay says");
  await button(page, "Ask again").click();
  await expect(team(page)).toContainText("Razorpay says the same as before.");
  await expect(team(page)).not.toContainText("isn't paid yet");
  await inspect(page, "the card is given");
  await tell(id, { status: "active", current_end: inAMonth() });
  await button(page, "Ask again").click();
  await expect(plan(page)).toHaveText("Current plan: Team");
});

test("the paid month is over, and Razorpay is silent", async ({ page }) => {
  const { email, id } = await onTeam(page);
  await tell(id, { answers: "breaks" });
  await changePlan(
    email,
    "current_end = now() - interval '1 day', checked_at = now() - interval '2 days'",
  );
  await page.reload();
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(state(page)).toHaveText(
    /^Razorpay didn't answer\. It last did on .* \(UTC\)\. ?The paid month ended on .* \(UTC\)\. Razorpay hasn't said yet what came after\. Team stays on until it answers, for three days at most\.$/,
  );
  await inspect(page, "the paid month is over");
});

test("on a small phone each link of Settings stays on one line", async ({
  page,
}) => {
  await newShop(page);
  const links = page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link");
  for (const path of ["/plan", "/account", "/keys"]) {
    await page.goto(path);
    await expect(links).toHaveCount(5);
    for (const width of [375, 360, 320]) {
      await page.setViewportSize({ width, height: 700 });
      const lines = await links.evaluateAll((all) =>
        all.map((one) => {
          const text = document.createRange();
          text.selectNodeContents(one);
          return text.getClientRects().length;
        }),
      );
      expect(lines, `${path} at ${width}`).toEqual([1, 1, 1, 1, 1]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
    }
  }
});

test("a charge that is tried again, given up, and Team started anew", async ({
  page,
}) => {
  const { id } = await onTeam(page);
  await tell(id, { status: "pending" });
  await page.reload();
  await expect(state(page)).toHaveText(
    "Razorpay couldn't take this month's payment and is trying again. Team stays on meanwhile.",
  );
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(button(page, "End Team")).toHaveAccessibleDescription(
    "This month isn't paid, so ending it takes Team away at once. Team can be started again.",
  );
  await inspect(page, "a charge that is tried again");
  await tell(id, { status: "halted" });
  await page.reload();
  await expect(state(page)).toHaveText(
    "Razorpay gave up on this month's payment, so the plan is Sandbox.",
  );
  await expect(plan(page)).toHaveText("Current plan: Sandbox");
  await inspect(page, "a charge given up");
  expect(await startTeam(page)).not.toBe(id);
  expect((await tell(id)).status).toBe("cancelled");
});

test("more used than the plan covers, and three days without Razorpay", async ({
  page,
}) => {
  const { email, id } = await onTeam(page);
  await openCases(email, 120);
  await tell(id, { answers: "breaks" });
  await changePlan(
    email,
    "current_end = now() - interval '4 days', checked_at = now() - interval '4 days'",
  );
  await page.reload();
  await expect(state(page)).toHaveText(
    /^Razorpay last answered on \d+ \w+, \d\d:\d\d \(UTC\)\. Team was on then, but nobody can tell whether it still is\. So the plan is Sandbox until Razorpay answers\.$/,
  );
  await expect(plan(page)).toHaveText("Current plan: Sandbox");
  await expect(page.getByRole("meter")).toHaveAccessibleName(
    /^120 of 50 cases used in /,
  );
  await expect(main(page)).toContainText(
    "This workspace has 120 open cases, and its plan covers 50 in a month. New tickets are taken again",
  );
  // Neither would work, as nobody can say what there is.
  await expect(button(page, "Start Team")).toHaveCount(0);
  await expect(button(page, "End Team")).toHaveCount(0);
  await expect(team(page)).toContainText(
    "Razorpay may still charge for Team. To end it before Razorpay answers, write to",
  );
  await inspect(page, "fallen to Sandbox");
  await tell(id, { answers: "yes" });
  await button(page, "Ask again").click();
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(main(page)).not.toContainText("New tickets");
});

test("a guest's shop stays on Sandbox", async ({ page }) => {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Open a guest shop" }).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  await page.goto("/plan");
  await expect(team(page)).toContainText("A guest shop stays on Sandbox.");
  await expect(plan(page)).toHaveText("Current plan: Sandbox");
  await expect(main(page).getByRole("button")).toHaveCount(0);
  await inspect(page, "a guest's plan");
});

test("others see the same without a button or the link, also when the role changed since", async ({
  page,
  browser,
}) => {
  const owner = await newShop(page);
  await startTeam(page);
  const other = await colleague(browser, owner, "viewer");
  await other.goto("/plan");
  await expect(state(other)).toHaveText(UNPAID);
  await expect(team(other)).toContainText("Only an admin can change the plan.");
  await expect(main(other).getByRole("button")).toHaveCount(0);
  const source = await (await other.request.get("/plan")).text();
  expect(source).toContain(UNPAID.slice(-20));
  expect(source).not.toContain("sub_");
  await inspect(other, "a viewer's plan");
  await other.context().close();

  await setRole(owner, "approver");
  await button(page, "Stay on Sandbox").click();
  await expect(said(page)).toHaveText("Only an admin can change the plan.");
  await page.reload();
  await expect(main(page).getByRole("button")).toHaveCount(0);
  await expect(link(page)).toHaveCount(0);
});

test("a sign-in from a day ago signs in again first, and comes back", async ({
  page,
}) => {
  const email = await newShop(page);
  await signedInADayAgo(email);
  // The page was open before the day was over.
  await button(page, "Start Team").click();
  await expect(said(page)).toContainText(OLD);
  await page.reload();
  await expect(team(page)).toContainText(OLD);
  await expect(button(page, "Start Team")).toHaveCount(0);
  await inspect(page, "a sign-in from a day ago");
  await main(page).getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fplan&again=1$/);
  await askForLink(page, email);
  await followLink(page, await linkFor(email));
  await expect(page).toHaveURL(/\/plan$/);
  await startTeam(page);
});

test("a double press sends one, and two tabs share one subscription", async ({
  page,
  context,
}) => {
  await newShop(page);
  const other = await context.newPage();
  await other.goto("/plan");
  await expect(button(other, "Start Team")).toBeVisible();
  const sent = countSent(page);
  await button(page, "Start Team").dblclick();
  await expect(state(page)).toHaveText(UNPAID);
  expect(sent).toHaveLength(1);
  const to = await link(page).getAttribute("href");
  const id = to?.split("/").at(-1) as string;
  await startTeam(other);
  await expect(link(other)).toHaveAttribute("href", to as string);

  // Dropped here, it is gone there too, and a press there says so.
  await button(page, "Stay on Sandbox").click();
  await expect(button(page, "Start Team")).toBeVisible();
  await button(other, "Stay on Sandbox").click();
  await expect(button(other, "Start Team")).toBeVisible();
  expect((await tell(id)).calls.filter((c) => c !== "read")).toEqual([
    "create",
    "cancel now",
  ]);
});

test("Team that was started and paid in another tab is shown at a press", async ({
  page,
  context,
}) => {
  await newShop(page);
  const other = await context.newPage();
  await other.goto("/plan");
  const id = await startTeam(other);
  await tell(id, { status: "active", current_end: inAMonth() });
  await other.reload();
  await expect(state(other)).toHaveText(PAID);
  await button(page, "Start Team").click();
  await expect(plan(page)).toHaveText("Current plan: Team");
  await expect(state(page)).toHaveText(PAID);
});

test("a screen of one workspace changes nothing in another", async ({
  page,
  context,
}) => {
  await newShop(page);
  const id = await startTeam(page);
  // Someone else's, in the same browser.
  await context.clearCookies();
  const other = await context.newPage();
  await newShop(other);
  const theirs = await startTeam(other);
  await button(page, "Stay on Sandbox").click();
  await expect(said(page)).toHaveText(ELSEWHERE);
  for (const one of [id, theirs])
    expect((await tell(one)).status).toBe("created");
  // Up to date, it is the other's, and shows nothing of the first.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(link(page)).toHaveAttribute("href", new RegExp(`${theirs}$`));
  await expect(said(page)).toHaveCount(0);
});

test("the way back in the browser asks again too", async ({ page }) => {
  await newShop(page);
  const id = await startTeam(page);
  await page.getByRole("link", { name: "Limits", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Limits");
  await tell(id, { status: "active", current_end: inAMonth() });
  await page.goBack();
  await expect(plan(page)).toHaveText("Current plan: Team");
});

test("a reply that is lost is not told as nothing", async ({ page }) => {
  await newShop(page);
  await page.route("**/plan", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await button(page, "Start Team").click();
  await expect(said(page)).toHaveText(LOST);
  await page.unroute("**/plan");
  await page.reload();
  await expect(state(page)).toHaveText(UNPAID);
});

test("what a lost reply left open is settled by news", async ({ page }) => {
  await newShop(page);
  await page.route("**/plan", async (route) => {
    if (!route.request().headers()["next-action"]) return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await button(page, "Start Team").click();
  await expect(said(page)).toHaveText(LOST);
  await page.unroute("**/plan");
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(state(page)).toHaveText(UNPAID);
  await expect(said(page)).toHaveCount(0);
});

test("signed out in another tab, a press leads to sign-in", async ({
  page,
  context,
}) => {
  await newShop(page);
  await context.clearCookies();
  await button(page, "Start Team").click();
  await expect(page).toHaveURL(/\/sign-in$/);
});

test("by keyboard alone, on a phone's width in the dark", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  await newShop(page);
  const focused = (name: string) =>
    expect(page.locator(":focus")).toHaveAccessibleName(name);
  const tab = async (...names: string[]) => {
    for (const name of names) {
      await page.keyboard.press("Tab");
      await focused(name);
    }
  };
  await button(page, "Start Team").focus();
  await page.keyboard.press("Enter");
  await focused("Team");
  await tab(
    "Pay at Razorpay (opens in a new tab)",
    "Ask again",
    "Stay on Sandbox",
  );
  const id = (await link(page).getAttribute("href"))?.split("/").at(-1);
  await tell(id as string, { status: "active", current_end: inAMonth() });
  await page.keyboard.press("Shift+Tab");
  await focused("Ask again");
  await page.keyboard.press("Enter");
  await expect(plan(page)).toHaveText("Current plan: Team");
  await focused("Team");
  await tab("End Team");
  await page.keyboard.press("Enter");
  await focused("Not now");
  await tab("End it");
  await page.keyboard.press("Enter");
  await expect(state(page)).toHaveText(ENDS);
  await focused("Team");
});
