import type { Page } from "@playwright/test";
import pg from "pg";
import { closesAt, guestLimits } from "../src/guest/limits";
import {
  askForLink,
  expect,
  followLink,
  linkFor,
  newEmail,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test opens its own shop.
test.describe.configure({ timeout: 120_000 });

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const open = (page: Page) => button(page, "Open a guest shop");
const asks = (page: Page) =>
  page.getByRole("navigation", { name: "Asks" }).getByRole("link");
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const toSignIn = /\/sign-in(\?|$)/;

/** One press on the sign-in screen, which ends on the new shop's Asks. */
async function openShop(page: Page) {
  await page.goto("/sign-in");
  await open(page).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
}
const who = async (page: Page) =>
  (await (await page.request.get("/api/auth/get-session")).json()) as {
    user: { id: string; createdAt: string };
  } | null;

/** Runs the next sample case from Asks and waits for its ask. */
async function runSample(page: Page, customer: string) {
  await page.goto("/asks");
  await button(page, "Run a sample case").click();
  await expect(asks(page).filter({ hasText: customer })).toBeVisible({
    timeout: 30_000,
  });
}

/** The shop's time runs out behind the page's back. */
async function deleteShop(id: string) {
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  await db.query("delete from auth.organization where id = $1", [id]);
  const { rowCount } = await db.query('delete from auth."user" where id = $1', [
    id,
  ]);
  await db.end();
  expect(rowCount).toBe(1);
}

/**
 * Notes if the page ever says a reply was lost, which it must not on the way to
 * sign-in. Read it with `saidNoReply`: going there keeps the same document.
 */
const watchForNoReply = (page: Page) =>
  page.evaluate(() => {
    const seen = window as { noReply?: boolean };
    seen.noReply = false;
    new MutationObserver(() => {
      if (document.body.innerText.includes("No reply came back"))
        seen.noReply = true;
    }).observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
    });
  });
const saidNoReply = (page: Page) =>
  page.evaluate(() => (window as { noReply?: boolean }).noReply);

/**
 * Stops the Asks screen looking again every few seconds, which would send a
 * signed-out person away before they pressed anything.
 */
const stopLooking = (page: Page) =>
  page.evaluate(() =>
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    }),
  );

test("from the sign-in screen to a shop of one's own in one press, and through the three samples", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await expect(
    main(page).getByText(
      `A sample shop of your own for ${guestLimits.hours} hours. No email needed.`,
    ),
  ).toBeVisible();
  await expect(
    main(page).getByRole("link", { name: "Privacy" }),
  ).toHaveAttribute("href", "/privacy");
  await open(page).click();
  await expect(button(page, "Filling a shop with orders…")).toBeVisible();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });

  await runSample(page, "Maya R.");
  await asks(page).first().click();
  await expect(heading(page)).toHaveText(/^Refund \$95\.00 on order \d+\?$/);
  await button(page, "Decline").click();
  await page.getByLabel("Why not?").fill("It's past 30 days");
  await button(page, "Decline").click();
  await expect(page.getByText(/^Declined\./)).toBeVisible();
  await page.goto("/cases");
  await main(page).getByRole("link", { name: "Maya R." }).click();
  await expect(
    main(page).getByText(
      "What the crew did after your no is recorded too, for the reason “It's past 30 days”. It did not read yours.",
    ),
  ).toBeVisible();

  await runSample(page, "Tom H.");
  await runSample(page, "Priya N.");
});

test("where the recording ends, a person finishes or takes over, by mouse and by keyboard", async ({
  page,
}) => {
  await openShop(page);
  await runSample(page, "Maya R.");
  await asks(page).first().click();
  await button(page, "Approve refund of $95.00").click();
  await button(page, "Just this once").click();
  await runSample(page, "Tom H.");
  await runSample(page, "Priya N.");

  /** Says no once, and opens the question that comes after it. */
  async function decline(customer: string) {
    await asks(page).filter({ hasText: customer }).click();
    await expect(heading(page)).toHaveText(/^Refund \$\d+\.00 on order \d+\?$/);
    await button(page, "Decline").click();
    await page.getByLabel("Why not?").fill("No refund on this one.");
    await button(page, "Decline").click();
    await expect(page.getByText(/^Declined\./)).toBeVisible();
    await page.goto("/asks");
    const over = asks(page).filter({ hasText: "The recording ends here" });
    await expect(over).toContainText(customer, { timeout: 30_000 });
    await over.click();
    await expect(heading(page)).toHaveText(
      "The recording ends here, so a person finishes this one.",
    );
  }
  const offered = () =>
    page.getByRole("article").getByRole("button").allInnerTexts();

  await decline("Priya N.");
  expect(await offered()).toEqual(["Finish it yourself", "Take over"]);
  await inspect(page, "a question nothing can carry on");
  for (const key of ["d", "Control+Enter"]) await page.keyboard.press(key);
  await expect(page.getByRole("article").getByRole("textbox")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(page.getByLabel("Action")).toBeFocused();
  // Nobody reads an answer here, so there is still no button for one.
  expect(await offered()).toEqual(["Approve reply", "Cancel", "Take over"]);
  await page.keyboard.press("Tab");
  await page.keyboard.type("Sorry, this one stays as it is.");
  // In the sample shop the reply is part of the show.
  await expect(page.getByRole("article")).not.toContainText("own system");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText(/^Sending the reply in \d s$/)).toBeVisible();
  await page.goto("/cases");
  await main(page).getByRole("link", { name: "Priya N." }).click();
  await expect(main(page)).toContainText(
    "You chose a reply without changing anything",
    {
      timeout: 30_000,
    },
  );
  await expect(main(page)).toContainText("Sorry, this one stays as it is.");
  await expect(main(page)).not.toContainText("own system");

  await page.goto("/asks");
  await decline("Tom H.");
  await button(page, "Finish it yourself").click();
  await button(page, "Cancel").click();
  expect(await offered()).toEqual(["Finish it yourself", "Take over"]);
  await button(page, "Take over").focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Taken over. Shepley stopped working on it."),
  ).toBeVisible();

  await page.goto("/cases?state=taken_over");
  await expect(main(page).getByRole("row")).toHaveText([/^Case/, /^Tom H\./]);
});

test.describe("in a zone that is not UTC", () => {
  test.use({ timezoneId: "Asia/Kolkata" });

  test("the line says when it closes", async ({ page }) => {
    await openShop(page);
    const session = await who(page);
    const closes = closesAt(new Date(session?.user.createdAt ?? ""));
    const at = (zone: string) =>
      new Intl.DateTimeFormat("en-GB", {
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
        timeZone: zone,
      }).format(closes);
    const line = (day: string) =>
      `Guest shop. Closes at ${at("Asia/Kolkata")} ${day}. The agent’s answers here are recorded; everything after them is real.`;
    await expect(page.getByText(line("tomorrow"))).toBeVisible();
    await expect(page.locator("time")).toHaveAttribute(
      "datetime",
      closes.toISOString(),
    );
    // Before any script, the server can only say its own zone, and does.
    const sent = await (await page.request.get("/asks")).text();
    expect(sent).toContain(`${at("UTC")} UTC`);

    // Near the end it is the same day, for this visitor.
    await page.clock.setFixedTime(new Date(closes.getTime() - 1_000));
    await page.goto("/account");
    await expect(page.getByText(line("today"))).toBeVisible();
  });
});

test("a guest sees no passkey, no email and no sign-out", async ({ page }) => {
  await openShop(page);
  await page.goto("/account");
  await expect(heading(page)).toHaveText("Account");
  await expect(
    main(page).getByText("Guest shop", { exact: true }),
  ).toBeVisible();
  await expect(main(page)).not.toContainText(/passkey|email|guest\.invalid/i);
  await expect(button(page, "Sign out")).toHaveCount(0);
  await expect(button(page, "Close this shop now")).toBeVisible();
});

test("from a guest shop to the sign-in form, back again, and in with a mailed link", async ({
  page,
}) => {
  await openShop(page);
  const id = (await who(page))?.user.id ?? "";
  const toForm = page
    .getByText("Have an account?")
    .getByRole("link", { name: "Sign in" });
  await toForm.click();
  await expect(page).toHaveURL(toSignIn);
  const leaves =
    "Your guest shop closes by itself after 24 hours. Signing in here leaves it.";
  await expect(main(page)).toContainText(leaves);
  await inspect(page, "a guest on /sign-in");
  await main(page)
    .getByRole("link", { name: "Back to your guest shop" })
    .click();
  await expect(page).toHaveURL(/\/asks$/);
  expect((await who(page))?.user.id).toBe(id);

  // A link that was used or is too old says so, and does not drop them there.
  await followLink(
    page,
    "/sign-in/link?token=used&callbackURL=%2Fasks&errorCallbackURL=%2Fsign-in",
  );
  await expect(page).toHaveURL(/\/sign-in\?error=INVALID_TOKEN$/);
  await expect(main(page)).toContainText(
    "This link has expired or was already used. Send a new one.",
  );
  const email = newEmail();
  await askForLink(page, email);
  await page.goto(await linkFor(email));
  await expect(main(page)).toContainText(leaves);
  await inspect(page, "the mailed link, for a guest");
  await button(page, "Sign in to Shepley").click();
  await expect(page).toHaveURL(/\/welcome$/);
  expect((await who(page))?.user.id).not.toBe(id);
  // As was said: the shop is still there, until its time is up.
  await deleteShop(id);
});

test("close now: back on the front page, and the old address leads to sign-in", async ({
  page,
}) => {
  await openShop(page);
  await page.goto("/account");
  await expect(
    page.getByText(
      "Its orders, cases and answers are deleted. This can’t be undone.",
    ),
  ).toBeVisible();
  // One press only asks. Keeping the shop puts things back.
  await button(page, "Close this shop now").click();
  await expect(button(page, "Keep the shop")).toBeFocused();
  await button(page, "Keep the shop").click();
  await expect(button(page, "Close this shop now")).toBeFocused();
  expect(await who(page)).not.toBeNull();

  await button(page, "Close this shop now").click();
  await button(page, "Close and delete it").click();
  await expect(heading(page)).toHaveText("It asks once.");
  await expect(page).toHaveURL("/");
  expect(await who(page)).toBeNull();
  // Nor does the browser still have the page of the closed shop.
  await page.goBack();
  await expect(page).toHaveURL(toSignIn);
});

test("the shop closes while an ask is open: pressing Approve leads to sign-in", async ({
  page,
}) => {
  await openShop(page);
  await runSample(page, "Maya R.");
  await asks(page).first().click();
  await expect(heading(page)).toHaveText(/^Refund \$95\.00/);
  await stopLooking(page);
  await deleteShop((await who(page))?.user.id ?? "");
  await watchForNoReply(page);
  await button(page, "Approve refund of $95.00").click();
  await expect(page).toHaveURL(toSignIn);
  expect(await saidNoReply(page)).toBe(false);
});

test("signed out under an open screen, the other presses lead to sign-in too", async ({
  page,
  context,
}) => {
  await openShop(page);
  const cookies = await context.cookies();
  /** Signs out unnoticed, presses, and expects sign-in. Then signs back in. */
  async function press(name: string) {
    await stopLooking(page);
    await context.clearCookies();
    await watchForNoReply(page);
    await button(page, name).click();
    await expect(page).toHaveURL(toSignIn);
    expect(await saidNoReply(page), name).toBe(false);
    await context.addCookies(cookies);
  }

  await press("Run a sample case");

  await runSample(page, "Maya R.");
  await asks(page).first().click();
  await button(page, "Approve refund of $95.00").click();
  // The panel would look at past cases once Undo closed, and lead away itself.
  await button(page, "Just this once").click();
  await expect(button(page, "Just this once")).toHaveCount(0);
  await press("Undo");

  await page.goto("/asks");
  await runSample(page, "Tom H.");
  await asks(page).filter({ hasText: "Tom H." }).click();
  await button(page, "Approve refund of $54.00").click();
  // Past cases are checked only once Undo has closed, and then it can save.
  await expect(page.getByText(/^Matches \d of your last/)).toBeVisible({
    timeout: 20_000,
  });
  const offered = page.url();
  await press("Save answer");

  // The Answers screen's own buttons meet it too.
  await page.goto(offered);
  await button(page, "Save answer").click();
  await expect(
    page.getByText("Saved. Shepley will use it from now on."),
  ).toBeVisible();
  await page.goto("/answers");
  await button(page, "Stop using").click();
  await press("Stop using it");
});

test("the sixth try says so", async ({ page, context, baseURL }) => {
  // A press while signed in counts too, and opens nothing.
  for (let i = 0; i < guestLimits.perDay; i++) {
    const tried = await page.request.post("/api/auth/guest", {
      data: {},
      headers: { origin: baseURL ?? "" },
    });
    expect(tried.status()).toBe(200);
  }
  await context.clearCookies();
  await page.goto("/sign-in");
  await open(page).click();
  const said = main(page).getByRole("alert");
  await expect(said).toHaveText(
    "Your internet address has used its five tries. Try again tomorrow. The cases on the front page still work.",
  );
  await expect(said.getByRole("link", { name: "front page" })).toHaveAttribute(
    "href",
    "/",
  );
  await expect(open(page)).not.toHaveAttribute("aria-disabled");
});

test("a full house and a failure say so", async ({ page }) => {
  let answer = { status: 503, body: '{"code":"FULL"}' };
  await page.route("**/api/auth/guest", (route) =>
    route.fulfill({ ...answer, contentType: "application/json" }),
  );
  await page.goto("/privacy");
  await open(page).click();
  const said = page.getByRole("banner").getByRole("alert");
  await expect(said).toHaveText(
    "All guest shops are in use. Try again later. The cases on the front page still work.",
  );
  answer = { status: 500, body: "{}" };
  await open(page).click();
  await expect(said).toHaveText("The shop didn't open. Try again.");
});

test("coming back to a page after a press finds the button ready again", async ({
  page,
}) => {
  // Never answered: the press stays under way.
  await page.route("**/api/auth/guest", () => {});
  await page.goto("/privacy");
  await open(page).click();
  await expect(button(page, "Filling a shop with orders…")).toBeVisible();
  // What a browser says when Back brings a page out of its cache.
  await page.evaluate(() =>
    dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })),
  );
  await expect(open(page)).not.toHaveAttribute("aria-disabled");
});

test("a second tab opens the same shop", async ({ page, context }) => {
  const second = await context.newPage();
  await page.goto("/sign-in");
  await second.goto("/sign-in");
  await open(page).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  const first = await who(page);
  await open(second).click();
  await expect(second).toHaveURL(/\/asks$/, { timeout: 30_000 });
  expect((await who(second))?.user.id).toBe(first?.user.id);
});

test("a public page says where one is, and links to a shop already open", async ({
  page,
}) => {
  await page.goto("/privacy");
  await expect(heading(page)).toHaveText("Privacy");
  await expect(open(page)).toBeVisible();
  const links = (where: "banner" | "contentinfo") =>
    page
      .getByRole(where)
      .getByRole("link")
      .evaluateAll((all) =>
        all.map((a) => [a.textContent, a.getAttribute("href")]),
      );
  const github = "https://github.com/abhimajeti24/shepley-refund-agent";
  expect(await links("banner")).toEqual([
    ["Shepley", "/"],
    ["Results", "/results"],
    ["Docs", "/docs"],
    ["Security", "/docs/security"],
    ["GitHub", github],
  ]);
  expect(await links("contentinfo")).toEqual([
    ["Results", "/results"],
    ["Docs", "/docs"],
    ["How it was built", "/case-study"],
    ["Pricing", "/pricing"],
    ["About", "/about"],
    ["Contact", "/contact"],
    ["Terms", "/terms"],
    ["Refunds", "/refunds"],
    ["Privacy", "/privacy"],
    ["GitHub", github],
    ["Sign in", "/sign-in"],
  ]);
  await expect(page.getByRole("contentinfo")).toContainText(
    "Shepley is in a pilot, by invitation. Payments for its plans are a test, and the sample shop is made up.",
  );

  await openShop(page);
  await page.goto("/privacy");
  await expect(
    page.getByRole("banner").getByRole("link", { name: "Open Shepley" }),
  ).toHaveAttribute("href", "/asks");
  await expect(open(page)).toHaveCount(0);
});
