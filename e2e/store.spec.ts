import { randomInt, randomUUID } from "node:crypto";
import type { APIRequestContext, Locator, Page } from "@playwright/test";
import { crewModels, type Role } from "../src/crew/models";
import type { Proposal } from "../src/shop/actions";
import { amount, inRupees, lately } from "../tests/helpers/shopify";
import {
  answers,
  askedFor,
  blankedCase,
  colleague,
  copiedEarlier,
  emailOf,
  expect,
  invite,
  invited,
  newStore,
  signedInADayAgo,
  signInAsNewPerson,
  tabTo,
  test,
  threeOf,
} from "./fixtures";
import { inspect } from "./inspect";
import {
  cancelAtShopify,
  giveBack,
  refundAtShopify,
  type Told,
} from "./shopify-stand-in";

/** Asks or tells the stand-in for Shopify. */
async function shopify(path: string, told: Partial<Told> = {}) {
  const res = await fetch(`${process.env.SHOPIFY_API}/${path}`, {
    method: "POST",
    body: JSON.stringify(told),
  });
  return res.json();
}
/** One that has an app, and that no other test uses. */
const storeWithApp = async (): Promise<string> =>
  (await shopify("free")).address;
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
    // Also not in what only a wider screen shows beside it.
    await expect(page.getByText(/sample|Tarn/i)).toHaveCount(0);
    await inspect(page, "welcome, for a store");

    await tabTo(page, page.getByRole("button", { name: "Open workspace" }));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/asks$/);

    const menu = page.getByRole("navigation", { name: "Main" });
    for (const [name, path, said] of [
      ["Asks", "/asks", "When a case needs a person, it waits here."],
      ["Cases", "/cases", "No cases yet."],
      ["Orders", "/shop", "Shepley isn't set up for this store yet."],
    ]) {
      await tabTo(page, menu.getByRole("link", { name }));
      await page.keyboard.press("Enter");
      await expect(page).toHaveURL(new RegExp(`${path}$`));
      await expect(page.getByRole("heading", { name, level: 1 })).toBeVisible();
      await expect(main(page)).toContainText(said);
      await expect(
        page.getByRole("heading", { name: "Before the first ticket" }),
      ).toBeVisible();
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
  await invited(page, "viewer");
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
  await expect(main(page)).toContainText("Shepley isn't set up");
});

const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
/** Opens the workspace of a store that has an app, and its orders page. */
async function atOrders(page: Page, role = "admin", store?: string) {
  const made = await invited(page, role, store ?? (await storeWithApp()));
  await page.getByRole("button", { name: "Open workspace" }).click();
  await expect(page).toHaveURL(/\/asks$/);
  await page.goto("/shop");
  return made;
}
/** Approves on Shopify's page. */
async function approve(page: Page) {
  await expect(page).toHaveURL(/\/admin\/oauth\/authorize\?/);
  await page.getByRole("link", { name: "Approve" }).click();
}

test.describe("connecting a store", () => {
  test("an admin connects it, the app is removed in Shopify, and they connect it again", async ({
    page,
    browser,
  }) => {
    const store = await storeWithApp();
    await shopify(`told/${store}`, { name: "Mara's hats", currency: "INR" });
    await atOrders(page, "admin", store);
    await expect(main(page)).toContainText(
      `Connect ${store}, and Shepley can read the orders of the people who write to you.`,
    );
    await inspect(page, "a store to connect");
    await tabTo(page, button(page, "Connect Shopify"));
    await page.keyboard.press("Enter");
    await approve(page);
    await expect(page).toHaveURL(/\/shop$/);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await expect(main(page).getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("banner")).toContainText("Mara's hats");
    await inspect(page, "a store that is connected");

    expect(await shopify(`removed/${store}`)).toEqual({ status: 200 });
    await page.reload();
    await expect(main(page)).toContainText(
      "Shopify says that the app was removed. The names, addresses and messages here are deleted 48 hours after that or a little later, unless you connect again.",
    );
    await inspect(page, "a store whose app was removed");

    // Someone who is no admin sees how it stands, and nothing to press.
    const context = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": `10.8.${randomInt(256)}.7` },
    });
    const other = await context.newPage();
    await atOrders(other, "approver", store);
    await expect(main(other)).toContainText(
      "Shopify says that the app was removed.",
    );
    await expect(main(other)).toContainText("An admin connects it again.");
    await expect(main(other).getByRole("button")).toHaveCount(0);
    await context.close();

    await button(page, "Connect again").click();
    await approve(page);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
  });

  test("a store in another currency says so, and going back leaves a button that works", async ({
    page,
  }) => {
    const { store } = await atOrders(page);
    await shopify(`told/${store}`, { currency: "EUR" });
    await button(page, "Connect Shopify").click();
    await expect(page).toHaveURL(/\/admin\/oauth\/authorize\?/);
    await page.goBack();
    await button(page, "Connect Shopify").click();
    await approve(page);
    await expect(page).toHaveURL(/\/shop\?problem=currency$/);
    await expect(main(page).getByRole("alert")).toHaveText(
      "Shepley works in US dollars and Indian rupees only, and this store uses another currency.",
    );
    await inspect(page, "a store that could not be connected");
    // As a browser does that kept the page. Playwright's own keeps none.
    await page.evaluate(() =>
      window.dispatchEvent(
        new PageTransitionEvent("pageshow", { persisted: true }),
      ),
    );
    await expect(page).toHaveURL(/\/shop$/);
    await expect(button(page, "Connect Shopify")).toBeVisible();
  });

  test("a press before the scripts have loaded counts", async ({ page }) => {
    const { store } = await atOrders(page);
    let loading = false;
    await page.route("**/_next/static/**/*.js*", (route) =>
      loading ? route.continue() : route.abort(),
    );
    await page.reload();
    loading = true;
    await button(page, "Connect Shopify").click();
    await approve(page);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
  });

  test("an admin who signed in a day ago does it once more first", async ({
    page,
  }) => {
    const { email } = await atOrders(page);
    await signedInADayAgo(email);
    // The button is still there, and says why it leads nowhere.
    await button(page, "Connect Shopify").click();
    const again = "To connect the store, sign in again.";
    await expect(main(page).getByRole("alert")).toContainText(again);
    await page.reload();
    await expect(main(page)).toContainText(again);
    await expect(main(page).getByRole("button")).toHaveCount(0);
    await inspect(page, "a store, signed in a day ago");
    await page.getByRole("link", { name: "Sign in again" }).click();
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fshop/);
  });
});

const LIST = "Before the first ticket";
/** Says yes to the policy, which a store needs before its first ticket. */
async function confirmPolicy(page: Page) {
  await page.goto("/policy");
  await button(page, "This is our policy").click();
  await expect(main(page)).toContainText("Confirmed by you on ");
}
const field = (page: Page, name: string) =>
  main(page).getByRole("textbox", { name, exact: true });
const caseRows = (page: Page) => main(page).getByRole("row");
/** What stands beside a yes to a typed ticket, for as long as the yes holds. */
const COPY_THERE =
  "Once the case is closed, you copy the reply there. Open the case";

test.describe("the first ticket, on a phone, by keyboard alone", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("from the invitation to a copied reply", async ({ page, context }) => {
    test.setTimeout(180_000);
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const store = await storeWithApp();
    await shopify(`told/${store}`, {
      name: "Mara's hats",
      currency: "INR",
      orders: [inRupees(lately())],
    });
    const press = async (target: Locator) => {
      await tabTo(page, target);
      await page.keyboard.press("Enter");
    };
    const step = (name: string) =>
      main(page).getByRole("link", { name, exact: true });
    const say = (text: string) => page.keyboard.insertText(text);
    const nav = (name: string) =>
      page
        .getByRole("navigation", { name: "Main" })
        .getByRole("link", { name });

    await invited(page, "admin", store);
    await press(page.getByRole("button", { name: "Open workspace" }));
    await expect(page).toHaveURL(/\/asks$/);
    await expect(page.getByRole("heading", { name: LIST })).toBeVisible();
    await expect(main(page).getByRole("listitem")).toHaveText([
      "Connect Shopify",
      "Read the policy and confirm it",
    ]);
    await inspect(page, "Asks, before the first ticket");
    // The form waits for the same.
    await page.goto("/cases/new");
    await expect(page.getByRole("heading", { name: LIST })).toBeVisible();
    await expect(main(page).getByRole("textbox")).toHaveCount(0);
    await inspect(page, "the form, before the first ticket");

    await press(step("Connect Shopify"));
    await expect(page).toHaveURL(/\/shop#connect$/);
    await press(button(page, "Connect Shopify"));
    await expect(page).toHaveURL(/\/admin\/oauth\/authorize\?/);
    await press(page.getByRole("link", { name: "Approve" }));
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await expect(main(page).getByRole("listitem")).toHaveText([
      "Connect Shopify Done",
      "Read the policy and confirm it",
      "Set your limits in rupees",
    ]);
    await inspect(page, "Orders, before the first ticket");

    await press(step("Read the policy and confirm it"));
    await expect(page).toHaveURL(/\/policy$/);
    await expect(main(page)).toContainText(
      "Shepley works by this policy. You can change the numbers of days and add clauses. Its own clauses can't be taken out.",
    );
    await inspect(page, "a policy to confirm");
    await press(button(page, "This is our policy"));
    await expect(main(page).getByText("Confirmed by you on ")).toBeFocused();
    await inspect(page, "a policy that is confirmed");

    await press(nav("Orders"));
    await press(step("Set your limits in rupees"));
    await expect(page).toHaveURL(/\/limits$/);
    for (const [name, text] of [
      ["Refund", "5,000"],
      ["Store credit", "1000"],
      ["Replacement", "5000"],
      ["Cancelling an order", "5000"],
      ["The whole shop in a day", "50,000"],
    ]) {
      await tabTo(page, field(page, name));
      await say(text);
    }
    await press(button(page, "Save limits"));
    await expect(main(page)).toContainText("Version 1 is saved.");

    await press(nav("Orders"));
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await expect(page.getByRole("heading", { name: LIST })).toHaveCount(0);
    await press(nav("Asks"));
    await expect(page).toHaveURL(/\/asks$/);
    await inspect(page, "Asks of a store that takes tickets");
    await press(step("New ticket"));
    await expect(page).toHaveURL(/\/cases\/new$/);
    await inspect(page, "a new ticket");

    // Nothing typed: each field says what it needs, and the first has the focus.
    const [email, message] = [
      field(page, "Customer's email"),
      field(page, "Message"),
    ];
    await press(button(page, "Open a case"));
    await expect(email).toBeFocused();
    await expect(email).toHaveAccessibleDescription(
      "Use an email address, like mara@example.com.",
    );
    await expect(message).toHaveAccessibleDescription(
      "Paste what the customer wrote. Shepley sends your customer nothing. You copy the reply when the case is done.",
    );
    await inspect(page, "a new ticket with nothing in it");
    await email.focus();
    await say("Mara Lind <Mara@Example.com>");
    await tabTo(page, message);
    await say("Order 1007 came torn.");
    await page.keyboard.press("Enter");
    await say("Can you help?");
    // Staff refund the shipping while the message is on its way. The case copies
    // the orders once it is open, and by then it came after the message.
    const refund = refundAtShopify(900, "5.00");
    refund.processedAt = new Date(Date.now() + 60_000).toISOString();
    const order = {
      ...inRupees(lately()),
      displayFinancialStatus: "PARTIALLY_REFUNDED",
      totalRefundedSet: amount("5.00"),
      refunds: [refund],
    };
    await shopify(`told/${store}`, {
      orders: [order as object] as Told["orders"],
    });
    await tabTo(page, button(page, "Open a case"));
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/cases\/case_/);
    await expect(main(page)).toContainText("Typed in by staff");
    await expect(
      page.getByRole("heading", { name: "No subject" }),
    ).toBeVisible();

    // No model answers here, so a person finishes it.
    await expect(step("Open the question")).toBeVisible({ timeout: 30_000 });
    await inspect(page, "a case that staff typed in");
    await press(step("Open the question"));
    await expect(page).toHaveURL(/\/asks\/ask_/);
    await expect(main(page)).toContainText("Mara Example");
    // Without a draft the question itself says what the form can't.
    await expect(
      main(page).getByRole("listitem").filter({ hasText: "refunded" }),
    ).toHaveText("₹5.00 of order 1007 was refunded after the customer wrote.");
    await press(button(page, "Finish it yourself"));
    const reply = field(page, "Reply");
    await expect(reply).toHaveAccessibleDescription(
      "Shepley sends your customer nothing. You copy the reply when the case is done.",
    );
    await inspect(page, "finishing a case that staff typed in");
    const lines = ["Dear Mara,", "", "  I'm sorry — a new hat is on its way. "];
    await tabTo(page, reply);
    for (const [i, line] of lines.entries()) {
      if (i) await page.keyboard.press("Enter");
      await say(line);
    }
    await tabTo(page, button(page, "Approve reply"));
    await page.keyboard.press("Control+Enter");
    await expect(main(page)).toContainText("Nothing needs you.", {
      timeout: 30_000,
    });

    // Where the yes is said, the way to the reply is too.
    await expect(main(page)).toContainText(`Approved. ${COPY_THERE}`);
    await inspect(page, "Asks after a yes to a typed ticket");
    await press(step("Open the case"));
    await expect(page).toHaveURL(/\/cases\/case_/);
    await expect(button(page, "Copy reply")).toBeVisible({ timeout: 30_000 });
    await expect(main(page)).toContainText(
      "Shepley sends your customer nothing. Copy the reply and send it yourself.",
    );
    await press(button(page, "Copy reply"));
    await expect(main(page).getByRole("status")).toHaveText("Copied.");
    // As it was typed, and nothing of the page around it. Windows itself ends
    // the lines on its clipboard in its own way.
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    expect(copied.replaceAll("\r\n", "\n")).toBe(lines.join("\n"));
    await inspect(page, "a case with a copied reply");

    await press(nav("Cases"));
    await expect(page).toHaveURL(/\/cases$/);
    // One for the names of the columns: two presses were one case.
    await expect(caseRows(page)).toHaveCount(2);
    await inspect(page, "Cases of a store");

    // The order it is about is there, in the store's own currency.
    await page.goto("/shop/1007");
    await expect(main(page)).toContainText("₹148.86");
    await expect(page.getByText(/sample|Tarn/i)).toHaveCount(0);
  });
});

/** The workspace of a store that takes tickets, at the form. */
async function atForm(page: Page, store?: string) {
  const made = await atOrders(page, "admin", store);
  await button(page, "Connect Shopify").click();
  await approve(page);
  await confirmPolicy(page);
  await page.goto("/cases");
  await main(page).getByRole("link", { name: "New ticket" }).click();
  await field(page, "Customer's email").fill("mara@example.com");
  await field(page, "Subject").fill("Torn hat");
  await field(page, "Message").fill("It came torn.");
  return made;
}

test("a press whose answer is lost keeps what was typed, and the next one opens the same case", async ({
  page,
}) => {
  await atForm(page);
  let lost = false;
  await page.route("**/cases/new", async (route) => {
    if (lost || route.request().method() !== "POST") return route.continue();
    lost = true;
    // It arrives, and the network breaks before the answer does.
    await route.fetch();
    await route.abort();
  });
  await button(page, "Open a case").click();
  const problem = main(page).getByRole("alert").filter({ hasText: "went" });
  await expect(problem).toHaveText(
    "Something went wrong, and the ticket may be stored already. Wait a minute, then press the button once more. It opens no second case.",
  );
  await expect(problem).toBeFocused();
  await expect(field(page, "Message")).toHaveValue("It came torn.");
  await inspect(page, "a new ticket whose answer was lost");
  await button(page, "Open a case").click();
  await expect(page).toHaveURL(/\/cases\/case_/);
  await page.goto("/cases");
  await expect(caseRows(page)).toHaveCount(2);
});

test("going back from the case does not lead to the form that opened it", async ({
  page,
}) => {
  await atForm(page);
  await button(page, "Open a case").click();
  await expect(page).toHaveURL(/\/cases\/case_/);
  await page.goBack();
  await expect(page).toHaveURL(/\/cases$/);
  await expect(caseRows(page)).toHaveCount(2);
  // A new form is a new case, whatever is in it.
  await main(page).getByRole("link", { name: "New ticket" }).click();
  await expect(field(page, "Message")).toHaveValue("");
});

test("an order that is too old: the form says what Shopify shows, and not that there is none", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await atForm(page);
  await field(page, "Message").fill("Where is order 1003?");
  await button(page, "Open a case").click();
  await expect(page).toHaveURL(/\/cases\/case_/);
  await page.goto("/asks");
  await expect(main(page)).toContainText("I can't see order 1003", {
    timeout: 30_000,
  });
  await openAsk(page);
  await button(page, "Finish it yourself").click();
  await expect(main(page).getByLabel("Action")).toHaveAccessibleDescription(
    "Shopify shows no order of this customer from the last 60 days.",
  );
  await inspect(page, "finishing a case whose order is too old");
});

test("once the access is over no ticket is taken, and every screen leads to connecting again", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { store } = await atForm(page);
  // Shopify ends it, and no message says so.
  await shopify(`told/${store}`, { access: [], refresh: [], follower: null });
  const asks = await page.context().newPage();
  await asks.goto("/cases/new");
  await field(asks, "Customer's email").fill("mara@example.com");
  await field(asks, "Message").fill("Did you read this?");
  await button(asks, "Open a case").click();
  await expect(asks).toHaveURL(/\/cases\/case_/);
  await asks.goto("/asks");
  await expect(main(asks)).toContainText(
    "Shopify no longer lets me in, so this one is yours.",
    { timeout: 30_000 },
  );
  await openAsk(asks);
  // Nobody could look, so nothing is said of the customer.
  const unknown =
    "Shopify no longer lets Shepley in, so the orders are not known.";
  await expect(main(asks).getByText(unknown)).toBeVisible();
  await inspect(asks, "a question of a store whose access is over");
  await button(asks, "Finish it yourself").click();
  await expect(main(asks).getByLabel("Action")).toHaveAccessibleDescription(
    unknown,
  );
  await inspect(asks, "finishing a case once the access is over");

  // The form was opened before that was known.
  await button(page, "Open a case").click();
  await expect(main(page).getByRole("alert")).toHaveText(
    "This workspace takes no tickets at the moment. The Orders page lists what is missing, and an admin does that.",
  );
  await expect(field(page, "Message")).toHaveValue("It came torn.");
  await inspect(page, "a ticket that is not taken");

  const next = "Before the next ticket";
  const context = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": `10.8.${randomInt(256)}.8` },
  });
  const other = await context.newPage();
  await atOrders(other, "approver", store);
  for (const [who, screen] of [
    [page, "an admin"],
    [other, "an approver"],
  ] as const)
    for (const path of ["/shop", "/cases", "/cases/new"]) {
      await who.goto(path);
      await expect(who.getByRole("heading", { name: next })).toBeVisible();
      await expect(main(who).getByRole("listitem")).toHaveText([
        "Connect Shopify again",
        "Read the policy and confirm it Done",
      ]);
      await expect(main(who).getByText("An admin does this.")).toHaveCount(
        who === other ? 1 : 0,
      );
      await expect(
        main(who).getByRole("link", { name: "New ticket" }),
      ).toHaveCount(0);
      await inspect(who, `${path} once the access is over, for ${screen}`);
    }
  await other.goto("/shop");
  await expect(main(other)).toContainText(
    "Shopify has ended Shepley's access to the store. No new ticket is taken until you connect again, and open cases go to a person.",
  );
  await expect(main(other)).toContainText("An admin connects it again.");
  await context.close();

  await main(page).getByRole("link", { name: "Connect Shopify again" }).click();
  await button(page, "Connect again").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);
  await page.goto("/cases");
  await expect(
    main(page).getByRole("link", { name: "New ticket" }),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: next })).toHaveCount(0);
});

/** Opens the case of the ticket in the form, and gives its address. */
async function openCase(page: Page) {
  await button(page, "Open a case").click();
  await expect(page).toHaveURL(/\/cases\/case_/);
  return new URL(page.url()).pathname;
}
/** Opens the one question on a page of its own, which is all that a phone shows. */
async function openAsk(page: Page) {
  await page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link")
    .click();
  await expect(page).toHaveURL(/\/asks\/ask_/);
}
/** Writes the reply on the ask that is open, and says yes to it. */
async function reply(page: Page, text: string) {
  await button(page, "Finish it yourself").click({ timeout: 30_000 });
  await field(page, "Reply").fill(text);
  await button(page, "Approve reply").click();
}

test("a yes to a typed ticket leads to its case, until it is taken back or another ask is answered", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await atForm(page);
  const first = await openCase(page);
  await page.goto("/cases/new");
  await field(page, "Customer's email").fill("mara@example.com");
  await field(page, "Subject").fill("Lost hat");
  await field(page, "Message").fill("It never came.");
  const second = await openCase(page);
  await page.goto("/asks");
  await expect(main(page)).toContainText("2 waiting", { timeout: 30_000 });
  const said = main(page).getByRole("status").first();
  const link = main(page).getByRole("link", { name: "Open the case" });

  await reply(page, "A new hat is on its way.");
  await expect(said).toContainText(`Approved. ${COPY_THERE}`);
  await expect(link).toHaveAttribute("href", first);
  await button(page, "Undo").click();
  await expect(said).toHaveText("Stopped. The case was not closed.");
  await expect(link).toHaveCount(0);

  // An undo that gets no answer took nothing back that anyone knows of.
  await expect(main(page)).toContainText("It never came.");
  await reply(page, "We are looking for it.");
  await expect(link).toHaveAttribute("href", second);
  await page.route("**/asks**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await button(page, "Undo").click();
  await expect(said).toHaveText(
    /^No reply came back, .* Once the case is closed, you copy the reply there\. Open the case$/,
  );
  await expect(link).toHaveAttribute("href", second);
  await page.unroute("**/asks**");

  // The first one is asked again, and this time a person takes it.
  await button(page, "Take over").click({ timeout: 30_000 });
  await expect(said).toHaveText("Taken over. Shepley stopped working on it.");
  await expect(link).toHaveCount(0);
  await page.goto(first);
  await expect(main(page)).toContainText("Taken over");
  await expect(button(page, "Copy reply")).toHaveCount(0);
});

test("an approver who is removed while their page is open can approve nothing on it", async ({
  page,
  browser,
}) => {
  test.setTimeout(120_000);
  const { email } = await atForm(page);
  const opened = await openCase(page);
  const other = await colleague(browser, email, "approver");
  await other.goto("/asks");
  await button(other, "Finish it yourself").click({ timeout: 30_000 });
  await field(other, "Reply").fill("A new hat is on its way.");

  await page.goto("/people");
  await button(page, `Remove ${await emailOf(other)}`).click();
  await button(page, "Remove them").click();
  await expect(main(page)).toContainText("is removed.");
  await button(other, "Approve reply").click();
  await expect(other).toHaveURL(/\/sign-in(\?|$)/);
  await other.goto(opened);
  await expect(other).toHaveURL(/\/sign-in\?next=/);
  await other.context().close();
  // It still waits, for somebody who works there.
  await page.goto("/asks");
  await expect(button(page, "Finish it yourself")).toBeVisible();
});

test("the reply is there to copy once it has gone through, and a browser that refuses says so", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await atForm(page);
  await openCase(page);
  await page.goto("/asks");
  await reply(page, "A new hat is on its way.");
  // At once, while it could still be taken back.
  await main(page).getByRole("link", { name: "Open the case" }).click();
  await expect(main(page)).toContainText(
    "Running. This page updates by itself",
  );
  const copy = button(page, "Copy reply");
  await expect(copy).toHaveCount(0);
  await expect(copy).toBeVisible({ timeout: 30_000 });

  await page.evaluate(() => {
    const refuses = { writeText: () => Promise.reject(new Error("no")) };
    Object.defineProperty(navigator, "clipboard", { get: () => refuses });
  });
  await copy.click();
  await expect(main(page).getByRole("status")).toHaveText(
    "Your browser didn't allow it. Select the text and copy it.",
  );
  await expect(main(page).getByText("Copied.", { exact: true })).toHaveCount(0);
  await inspect(page, "a reply that could not be copied");
});

test("an admin whose policy was changed meanwhile reads that, though the new one is confirmed", async ({
  page,
}) => {
  await atOrders(page);
  await page.goto("/policy");
  await expect(button(page, "This is our policy")).toBeVisible();
  const other = await page.context().newPage();
  await other.goto("/policy");
  await main(other).getByRole("link", { name: "Change the policy" }).click();
  await button(other, "Add a clause").click();
  await main(other).getByRole("textbox").last().fill("Be kind.");
  await button(other, "Save policy").click();
  await expect(main(other)).toContainText("Confirmed by you on ");

  await button(page, "This is our policy").click();
  // The form further down names what changed. This stands where they pressed.
  const changed = main(page).getByRole("alert").filter({ hasText: "again" });
  await expect(changed).toHaveText(
    "The policy has changed since you opened this page. Read it again.",
  );
  await expect(changed).toBeFocused();
  // The text to read again is the new one.
  await expect(main(page)).toContainText("Confirmed by you on ");
  await expect(main(page)).toContainText("Version 2, in use");
  await expect(main(page)).toContainText("Be kind.");
  // The form scrolls to its own message when a version comes in.
  await expect(changed).toBeInViewport();
  await inspect(page, "a policy that was changed before the yes");

  // They read it, and save one of their own. Nothing changed under that one.
  await main(page).getByRole("textbox").last().fill("Be kinder.");
  // The first press shows what the other one changed.
  await button(page, "Save policy").click();
  await button(page, "Save policy").click();
  const saved = main(page).getByText("Version 3 is saved.");
  await expect(saved).toBeVisible();
  await expect(main(page)).toContainText("Version 3, in use");
  await expect(changed).toHaveCount(0);
  // Nor does the page go back up to what it said before.
  await expect(saved).toBeInViewport();
  await expect(button(page, "Save policy")).toBeFocused();
});

test("an admin who signed in a day ago does it once more before the policy counts", async ({
  page,
}) => {
  const { email } = await atOrders(page);
  await page.goto("/policy");
  await signedInADayAgo(email);
  await button(page, "This is our policy").click();
  await expect(main(page).getByRole("alert")).toContainText(
    "To confirm the policy, sign in again. It has been more than a day.",
  );
  await inspect(page, "a policy to confirm, signed in a day ago");
});

/** What one of the crew's roles answers. */
const turn = (role: Role, block: object, stop_reason = "end_turn") => ({
  id: `msg_${randomUUID()}`,
  type: "message",
  role: "assistant",
  model: crewModels[role],
  content: [block],
  stop_reason,
  usage: { input_tokens: 1000, output_tokens: 100 },
});
const says = (role: Role, value: object) =>
  turn(role, { type: "text", text: JSON.stringify(value) });

/** Mara writes about her order, and the crew drafts this. Gives the case. */
async function drafted(
  page: Page,
  request: APIRequestContext,
  store: string,
  { message, ...draft }: { message: string } & Proposal,
): Promise<string> {
  await page.goto("/keys");
  await main(page).getByRole("textbox", { name: "Name" }).fill("Till");
  await button(page, "Make a key").click();
  const key = await main(page)
    .getByRole("textbox", { name: /^Key “/ })
    .inputValue();

  // The run waits for Shopify until the crew has its answers.
  await shopify(`told/${store}`, { waits: true });
  const sent = await request.post("/api/v1/tickets", {
    headers: {
      authorization: `Bearer ${key}`,
      "idempotency-key": randomUUID(),
    },
    data: {
      from: "mara@example.com",
      subject: "My order",
      message,
    },
  });
  expect(sent.status()).toBe(201);
  const { id: caseId } = await sent.json();
  await answers(caseId, [
    says("intake", {
      intent: "other",
      orderNumbers: [1007],
      claims: [],
      requestedOutcome: "unclear",
      steering: { flagged: false, passage: null },
    }),
    turn(
      "supervisor",
      {
        type: "tool_use",
        id: `toolu_${randomUUID()}`,
        name: "draft",
        input: { goal: "Answer her.", open: null, answers: [] },
      },
      "tool_use",
    ),
    says("resolver", draft),
    says("checker", { agree: true, problem: null }),
  ]);
  await shopify(`told/${store}`, { waits: false });
  return caseId;
}

test("the page of a question follows the order in Shopify, and a yes to the old one is asked again", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const store = await storeWithApp();
  const order = lately();
  await shopify(`told/${store}`, { orders: [order] });
  await atOrders(page, "admin", store);
  await button(page, "Connect Shopify").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);
  await confirmPolicy(page);
  const caseId = await drafted(page, request, store, {
    message: "Did order 1007 arrive?",
    action: "reply_only",
    orderNumber: 1007,
    lines: [],
    amountCents: null,
    clauses: [],
    reply: "It arrived five days ago.",
  });

  await page.goto("/asks");
  const heading = main(page).getByRole("heading", {
    name: "Reply without changing anything?",
  });
  const changed = main(page).getByText(
    "The order changed since this was asked:",
  );
  const WHY = "In a real shop a person approves everything.";
  await expect(heading).toBeVisible({ timeout: 30_000 });
  await expect(main(page)).toContainText(WHY);
  await expect(changed).toHaveCount(0);
  await inspect(page, "a question of a store");

  // Staff refund a hat there. The page looks again by itself.
  order.displayFinancialStatus = "PARTIALLY_REFUNDED";
  order.totalRefundedSet = amount("23.33");
  const lines = [{ lineId: "100702", quantity: 1 }];
  const refunds = [refundAtShopify(900, "23.33", ["SUCCESS"], lines)];
  await shopify(`told/${store}`, {
    orders: [{ ...order, refunds } as object] as Told["orders"],
  });
  await copiedEarlier(caseId);
  await expect(changed).toBeVisible();
  await expect(main(page)).toContainText("$23.33 more was refunded.");
  // And on the page of its own, which is all a phone shows.
  await page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: "Mara Example" })
    .click();
  await expect(page).toHaveURL(/\/asks\/ask_/);
  await expect(changed).toBeVisible();
  await inspect(page, "a question whose order changed");
  await page.goto("/asks");

  await button(page, "Approve reply").click();
  await expect(main(page)).toContainText(
    "The order changed while this waited:",
    { timeout: 30_000 },
  );
  await expect(main(page)).toContainText(WHY);
  await expect(changed).toHaveCount(0);

  // Of the order as it is now, a yes counts.
  await button(page, "Approve reply").click();
  await expect(main(page)).toContainText("Nothing needs you.", {
    timeout: 30_000,
  });
  // The shop's own system sent this one, and fetches the reply itself.
  await expect(main(page)).toContainText("Approved.");
  await expect(
    main(page).getByRole("link", { name: "Open the case" }),
  ).toHaveCount(0);
  await page.goto(`/cases/${caseId}`);
  await expect(main(page)).toContainText("It arrived five days ago.");
  // It was asked only because a person approves everything in a store, both times.
  await page.goto("/shop");
  await expect(main(page)).toContainText(
    "Shepley would have done 1 of 1 case alone. Nobody decided otherwise. Only cases that a person has answered count.",
  );
  await inspect(page, "the orders of a store, with what it would do alone");
});

test("approve a refund, see it on the order, also where Shopify says no at first", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const store = await storeWithApp();
  await shopify(`told/${store}`, { orders: [lately()] });
  await atOrders(page, "admin", store);
  await button(page, "Connect Shopify").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);
  await confirmPolicy(page);
  const caseId = await drafted(page, request, store, {
    message: "One of the hats of order 1007 came torn.",
    action: "refund",
    orderNumber: 1007,
    lines: [{ lineId: "100702", quantity: 1 }],
    amountCents: 2333,
    clauses: ["4.1"],
    reply: "Your refund is on its way.",
  });
  await shopify(`told/${store}`, { on: { Refund: ["refused"] } });
  await page.goto("/asks");
  const yes = button(page, "Approve refund of $23.33");
  await expect(yes).toBeVisible({ timeout: 30_000 });
  await yes.click();
  await expect(main(page)).toContainText("Shopify said: ", {
    timeout: 30_000,
  });
  await expect(main(page)).toContainText("This could not be carried out.");
  await inspect(page, "a refund that Shopify refused");

  await yes.click();
  await expect(main(page)).toContainText("Nothing needs you.", {
    timeout: 30_000,
  });
  await page.goto(`/cases/${caseId}`);
  await expect(main(page)).toContainText("Your refund is on its way.");
  await page.goto("/shop/1007");
  await expect(main(page)).toContainText(/Refunded\s*\$23\.33/);
  const { refunds } = await shopify(`told/${store}`);
  expect(refunds).toHaveLength(2);
});

test("approve a cancellation, and see the order cancelled with its money back", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const store = await storeWithApp();
  const order = lately();
  order.fulfillments = [];
  await shopify(`told/${store}`, { orders: [order] });
  await atOrders(page, "admin", store);
  await button(page, "Connect Shopify").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);
  await confirmPolicy(page);
  const caseId = await drafted(page, request, store, {
    message: "Please cancel order 1007.",
    action: "cancel_order",
    orderNumber: 1007,
    lines: [],
    amountCents: 14886,
    clauses: ["6.1"],
    reply: "Your order is cancelled.",
  });
  await page.goto("/asks");
  const yes = button(page, "Approve cancelling and refunding $148.86");
  await expect(yes).toBeVisible({ timeout: 30_000 });
  await yes.click();
  await expect(main(page)).toContainText("Nothing needs you.", {
    timeout: 30_000,
  });
  await page.goto(`/cases/${caseId}`);
  await expect(main(page)).toContainText(
    "Cancelled order 1007 and refunded all that was left of it",
  );
  await expect(main(page)).toContainText("Your order is cancelled.");
  await page.goto("/shop/1007");
  await expect(main(page)).toContainText("Cancelled");
  await expect(main(page)).toContainText(/Refunded\s*\$148\.86/);
  const { cancels } = await shopify(`told/${store}`);
  expect(cancels).toHaveLength(1);
});

test.describe("whether something went out, on a phone, by keyboard alone", () => {
  test.use({ viewport: { width: 375, height: 700 } });

  test("Shopify shows the refund right when they say that it didn't", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(150_000);
    const store = await storeWithApp();
    const order = lately();
    await shopify(`told/${store}`, { orders: [order] });
    await atOrders(page, "admin", store);
    await button(page, "Connect Shopify").click();
    await approve(page);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await confirmPolicy(page);
    const caseId = await drafted(page, request, store, {
      message: "One of the hats of order 1007 came torn.",
      action: "refund",
      orderNumber: 1007,
      lines: [{ lineId: "100702", quantity: 1 }],
      amountCents: 2333,
      clauses: ["4.1"],
      reply: "Your refund is on its way.",
    });
    const press = async (target: Locator) => {
      await tabTo(page, target);
      await page.keyboard.press("Enter");
    };
    await page.goto("/asks");
    const list = page.getByRole("navigation", { name: "Asks" });
    await expect(list).toContainText("Refund $23.33", { timeout: 30_000 });
    await shopify(`told/${store}`, { denied: ["refundCreate"] });
    await press(list.getByRole("link"));
    await expect(page).toHaveURL(/\/asks\/ask_/);
    await expect(button(page, "Approve refund of $23.33")).toBeEnabled();
    await page.keyboard.press("Control+Enter");
    const said = main(page).getByRole("status").first();
    await expect(said).toContainText("Approved");

    const QUESTION =
      "I can't tell whether this refund went out. Please look in Shopify.";
    await page.goto("/asks");
    await expect(list).toContainText(QUESTION, { timeout: 30_000 });
    await press(list.getByRole("link"));
    await expect(page).toHaveURL(/\/asks\/ask_/);
    const [yes, no] = [
      button(page, "It went out"),
      button(page, "It didn\u2019t"),
    ];
    await expect(yes).toHaveAccessibleDescription(
      "\u201cIt went out\u201d closes the case and releases the reply.",
    );
    await expect(no).toHaveAccessibleDescription(
      "\u201cIt didn\u2019t\u201d makes the case yours. Shepley sends nothing more for it. Look in Shopify first, and do there what is still to do.",
    );
    await expect(main(page)).toContainText(
      /I started this on .*: a refund of \$23\.33 on order 1007\./,
    );
    await expect(main(page)).toContainText(
      "Shopify showed no refund of mine on this order. It can still turn up.",
    );
    // Nothing else can be said here, by button or by key.
    await expect(
      main(page).getByRole("button", { name: /Approve|Change|Decline|Take/ }),
    ).toHaveCount(0);
    for (const key of ["Control+Enter", "c", "d"])
      await page.keyboard.press(key);
    await expect(yes).toBeEnabled();
    await expect(main(page).getByRole("textbox")).toHaveCount(0);
    await inspect(page, "a refund that nobody can tell of");

    // A viewer reads all of it and presses nothing.
    const context = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": `10.8.${randomInt(256)}.9` },
    });
    const viewer = await context.newPage();
    await atOrders(viewer, "viewer", store);
    await viewer.goto(page.url());
    await expect(main(viewer)).toContainText("Only approvers can answer.");
    await expect(main(viewer)).toContainText(QUESTION);
    await expect(button(viewer, "It went out")).toHaveCount(0);
    await context.close();

    // It turns up while they look.
    const note = (await main(page).innerText()).match(/Shepley exe_\S+/)?.[0];
    giveBack(
      order,
      2333,
      ["SUCCESS"],
      [{ lineId: "100702", quantity: 1 }],
      note,
    );
    await shopify(`told/${store}`, { orders: [order] });
    await press(no);
    const shown = main(page).getByText("Shopify shows this refund now.");
    await expect(shown).toBeFocused();
    await expect(no).toHaveCount(0);
    await inspect(page, "a refund that Shopify shows after all");
    await press(yes);
    await expect(said).toContainText("Closed.");
    await page.goto(`/cases/${caseId}`);
    await expect(main(page)).toContainText("Refunded $23.33");
    await expect(main(page)).toContainText("Your refund is on its way.");
    await page.goto("/shop/1007");
    await expect(main(page)).toContainText(/Refunded\s*\$23\.33/);
  });
});

test("say that a cancellation didn't go out, and read on its case that it did later", async ({
  page,
  request,
}) => {
  test.setTimeout(150_000);
  const store = await storeWithApp();
  const order = lately();
  order.fulfillments = [];
  await shopify(`told/${store}`, { orders: [order] });
  await atOrders(page, "admin", store);
  await button(page, "Connect Shopify").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);
  await confirmPolicy(page);
  const caseId = await drafted(page, request, store, {
    message: "Please cancel order 1007.",
    action: "cancel_order",
    orderNumber: 1007,
    lines: [],
    amountCents: 14886,
    clauses: ["6.1"],
    reply: "Your order is cancelled.",
  });
  await page.goto("/asks");
  const yes = button(page, "Approve cancelling and refunding $148.86");
  await expect(yes).toBeVisible({ timeout: 30_000 });
  await shopify(`told/${store}`, { denied: ["orderCancel"] });
  await yes.click();
  await expect(main(page)).toContainText(
    "I can't tell whether this cancellation went out. Please look in Shopify.",
    { timeout: 30_000 },
  );
  await inspect(page, "a cancellation that nobody can tell of");
  const note = (await main(page).innerText()).match(/Shepley exe_\S+/)?.[0];
  const no = button(page, "It didn\u2019t");
  // Nor the end of a double press that began on what stood here before, nor a
  // key that was held down already.
  await no.dispatchEvent("click", { detail: 2 });
  await page.keyboard.down("Enter");
  await no.focus();
  await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  await expect(no).not.toHaveAttribute("aria-disabled", "true");
  await expect(no).toBeFocused();
  // Pressed twice, it is still one answer.
  await no.dblclick();
  const said = main(page).getByRole("status").first();
  await expect(said).toContainText(
    "It's yours now. Look at the order in Shopify first.",
  );
  // It arrives before they do anything there, and the case says so first.
  cancelAtShopify(order, note ?? null);
  await shopify(`told/${store}`, { orders: [order] });
  await copiedEarlier(caseId);
  await said.getByRole("link", { name: "Open the case" }).click();
  await expect(page).toHaveURL(new RegExp(`/cases/${caseId}$`));
  await expect(main(page)).toContainText(
    "Shopify shows order 1007 as cancelled now. Look there before you refund anything.",
  );
  await expect(main(page)).toContainText(
    "Shepley sends nothing more for this case, and released no reply.",
  );
  await expect(main(page)).toContainText("said that it didn't go out");
  await inspect(page, "a case whose cancellation turned up");
  await page.goto("/shop/1007");
  await expect(main(page)).toContainText(/Refunded\s*\$148\.86/);
});

test("two cases of one order: the second waits for the first, and is warned once that is said not to have gone out", async ({
  page,
  request,
}) => {
  test.setTimeout(180_000);
  const store = await storeWithApp();
  await shopify(`told/${store}`, { orders: [lately()] });
  await atOrders(page, "admin", store);
  await button(page, "Connect Shopify").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);
  await confirmPolicy(page);
  const refund = {
    action: "refund" as const,
    orderNumber: 1007,
    lines: [{ lineId: "100702", quantity: 1 }],
    amountCents: 2333,
    clauses: ["4.1"],
    reply: "Your refund is on its way.",
  };
  await drafted(page, request, store, {
    message: "One of the hats of order 1007 came torn.",
    ...refund,
  });
  await page.goto("/asks");
  const yes = button(page, "Approve refund of $23.33");
  await expect(yes).toBeVisible({ timeout: 30_000 });
  await shopify(`told/${store}`, { denied: ["refundCreate"] });
  await yes.click();
  const list = page.getByRole("navigation", { name: "Asks" });
  const doubt = list.getByRole("link", { name: /I can't tell whether/ });
  await expect(doubt).toBeVisible({ timeout: 30_000 });
  const second = await drafted(page, request, store, {
    message: "Did you get my mail? A hat of order 1007 came torn.",
    ...refund,
  });

  await page.goto("/asks");
  const other = list.getByRole("link", {
    name: /Refund \$23\.33 on order 1007/,
  });
  await expect(other).toBeVisible({ timeout: 30_000 });
  await other.click();
  await expect(page).toHaveURL(/\/asks\/ask_/);
  const OPEN =
    "A refund for another case of this order was started, and it isn't clear yet whether it went out. Until it is, Shepley sends no other refund or cancellation on this order.";
  await expect(main(page).getByText(OPEN)).toHaveCount(1);
  await expect(yes).toHaveAccessibleDescription(new RegExp(OPEN));
  await inspect(page, "a refund beside one that nobody can tell of");
  await yes.click();
  await expect(
    main(page).getByRole("alert").getByText(`${OPEN} So nothing was decided.`),
  ).toBeVisible();
  // What staff do there themselves is only told of it. A reply is not.
  await button(page, "Change").click();
  const action = main(page).getByRole("combobox", { name: "Action" });
  await action.selectOption({ label: "Store credit" });
  await expect(button(page, "Done in Shopify")).toHaveAccessibleDescription(
    new RegExp(OPEN),
  );
  await action.selectOption({ label: "Reply only" });
  await expect(main(page).getByText("Look at this first:")).toHaveCount(0);
  await button(page, "Cancel").click();

  const at = page.url();
  // Whoever takes it over may pay from the page of the case, which says it too.
  await page.goto(`/cases/${second}`);
  await expect(main(page)).toContainText(
    `${OPEN} Look at order 1007 in Shopify before you refund anything.`,
  );
  await inspect(page, "a case beside one that nobody can tell of");
  await page.goto(at);
  await doubt.click();
  await button(page, "It didn\u2019t").click();
  await expect(main(page).getByRole("status").first()).toContainText(
    "It's yours now.",
  );
  await page.goto(at);
  const DENIED =
    "A refund for another case of this order was started, and a person said that it didn't go out. It can still turn up, so look at order 1007 in Shopify first.";
  await expect(main(page).getByText(DENIED)).toHaveCount(1);
  await inspect(page, "a refund beside one that is said not to have gone out");
  await shopify(`told/${store}`, { denied: [] });
  await yes.click();
  await expect(main(page)).toContainText("Nothing needs you.", {
    timeout: 30_000,
  });
  await page.goto(`/cases/${second}`);
  await expect(main(page)).toContainText("Refunded $23.33", {
    timeout: 30_000,
  });
  const { refunds } = await shopify(`told/${store}`);
  expect(refunds).toHaveLength(1);
});

test.describe("what staff do in Shopify themselves, on a phone, by keyboard alone", () => {
  test.use({ viewport: { width: 375, height: 700 } });
  const THEN = "Then press this. It closes the case and releases the reply.";

  test("give store credit there, say so, take it back, and say so again", async ({
    page,
    request,
    browser,
  }) => {
    test.setTimeout(180_000);
    const store = await storeWithApp();
    await shopify(`told/${store}`, { orders: [lately()] });
    await atOrders(page, "admin", store);
    await button(page, "Connect Shopify").click();
    await approve(page);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await confirmPolicy(page);
    const caseId = await drafted(page, request, store, {
      message: "The hat of order 1007 is cheaper today.",
      action: "store_credit",
      orderNumber: 1007,
      lines: [],
      amountCents: 500,
      clauses: ["7.1"],
      reply: "We gave you $5.00 in store credit.",
    });
    const press = async (target: Locator) => {
      await tabTo(page, target);
      await page.keyboard.press("Enter");
    };
    const said = main(page).getByRole("status").first();
    const done = button(page, "Done in Shopify");

    await page.goto("/asks");
    const list = page.getByRole("navigation", { name: "Asks" });
    await expect(list).toContainText("Give $5.00 in store credit in Shopify?", {
      timeout: 30_000,
    });
    await press(list.getByRole("link"));
    await expect(page).toHaveURL(/\/asks\/ask_/);
    const first = page.url();
    await expect(done).toHaveAccessibleDescription(
      `Give $5.00 in store credit in Shopify first. ${THEN}`,
    );
    await expect(main(page).getByText(THEN)).toBeVisible();
    await expect(
      main(page).getByRole("button", { name: /^Approve/ }),
    ).toHaveCount(0);
    await inspect(page, "a question about store credit in a store");

    // The key that approves elsewhere only leads there, however often.
    await page.keyboard.press("Control+Enter");
    await expect(done).toBeFocused();
    await page.keyboard.press("Control+Enter");
    // Held a moment longer than Ctrl, it presses nothing either.
    await page.keyboard.down("Control");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Control");
    await page.keyboard.down("Enter");
    await page.keyboard.up("Enter");
    await expect(done).toBeEnabled();
    await expect(page).toHaveURL(first);
    await expect(said).toHaveText("");

    // The words follow what is changed.
    await page.keyboard.press("c");
    const amountField = field(page, "Amount");
    await tabTo(page, amountField);
    await amountField.selectText();
    await page.keyboard.insertText("9");
    await expect(done).toHaveAccessibleDescription(
      `Give $9.00 in store credit in Shopify first. ${THEN}`,
    );
    // Nobody is sent to give what would then be refused.
    await amountField.selectText();
    await page.keyboard.insertText("148.87");
    await expect(done).toHaveAccessibleDescription(
      "At most $148.86 can be given, which is what the order cost.",
    );
    await inspect(page, "too much store credit in a store");
    await amountField.selectText();
    await page.keyboard.insertText("nine");
    await expect(done).toHaveAccessibleDescription(
      "Fill this in first. Then do it in Shopify and press this.",
    );
    await press(button(page, "Cancel"));

    // The reply is nobody's to send before that.
    const other = await page.context().newPage();
    await other.goto(`/cases/${caseId}`);
    await expect(main(other)).toContainText("Waiting on a person.");
    await expect(
      main(other).getByText("Your own system passes this on"),
    ).toHaveCount(0);
    await other.close();

    await press(done);
    await expect(said).toContainText("Done in Shopify.");
    await expect(main(page)).toContainText(/Closing the case in \d s/);
    // The page moves on, and the focus with it. A key pressed before is lost.
    await expect(page).toHaveURL(/\/asks$/);
    await expect(page.locator(":focus")).toHaveRole("heading");
    await press(button(page, "Undo"));
    await expect(said).toHaveText("Stopped. Take it back in Shopify too.");
    await expect(list).toContainText("Take it back in Shopify too.", {
      timeout: 30_000,
    });
    await press(list.getByRole("link"));
    await expect(page).not.toHaveURL(first);
    await expect(done).toHaveAccessibleDescription(
      `Give $5.00 in store credit in Shopify first, if you haven't yet. ${THEN}`,
    );
    await expect(main(page)).toContainText(
      "You stopped this before the case closed. Take it back in Shopify too. What should happen instead?",
    );
    await inspect(page, "store credit that was taken back");

    // A viewer reads all of it and presses nothing.
    const context = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": `10.8.${randomInt(256)}.9` },
    });
    const viewer = await context.newPage();
    await atOrders(viewer, "viewer", store);
    await viewer.goto(page.url());
    await expect(main(viewer)).toContainText("Only approvers can answer.");
    await expect(button(viewer, "Done in Shopify")).toHaveCount(0);
    await context.close();

    await press(done);
    await expect(main(page)).toContainText("Nothing needs you.", {
      timeout: 30_000,
    });
    await page.goto(`/cases/${caseId}`);
    await expect(main(page)).toContainText(
      "Staff gave $5.00 in store credit in Shopify",
      { timeout: 30_000 },
    );
    await expect(main(page)).toContainText(
      "We gave you $5.00 in store credit.",
    );
    await inspect(page, "a case that staff closed in Shopify");
    await page.goto("/shop/1007");
    await expect(main(page)).toContainText(/Store credit\s*\$5\.00/);
    await expect(main(page)).not.toContainText("Refunded");
  });

  test("make a label for a ticket that nobody drafted for", async ({
    page,
  }) => {
    test.setTimeout(120_000);
    const store = await storeWithApp();
    const order = lately();
    await shopify(`told/${store}`, { orders: [order] });
    await atForm(page, store);
    await openCase(page);
    const caseId = page.url().split("/").at(-1) ?? "";
    await page.goto("/asks");
    await expect(main(page)).toContainText("1 waiting", { timeout: 30_000 });
    await openAsk(page);
    await tabTo(page, button(page, "Finish it yourself"));
    await page.keyboard.press("Enter");
    const done = button(page, "Done in Shopify");
    const choose = (name: string, value: string) =>
      main(page).getByLabel(name, { exact: true }).selectOption(value);
    await choose("Action", "store_credit");
    const fill = "Fill this in first. Then do it in Shopify and press this.";
    await expect(done).toHaveAccessibleDescription(fill);
    await inspect(page, "finishing with store credit, nothing filled in yet");
    await choose("Order", "1007");
    await field(page, "Amount").fill("1,00");
    await field(page, "Reply").fill("Here you are.");
    await expect(done).toHaveAccessibleDescription(fill);
    await field(page, "Amount").fill("100");
    await expect(done).toHaveAccessibleDescription(
      `Give $100.00 in store credit in Shopify first. ${THEN}`,
    );
    await choose("Action", "return_label");
    await choose("Wool hat", "1");
    await expect(done).toHaveAccessibleDescription(
      `Make the return label in Shopify first. ${THEN}`,
    );
    await inspect(page, "finishing with a return label");

    // While they are at it, both hats are refunded and the parcel moves again.
    const lines = [{ lineId: "100702", quantity: 2 }];
    order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    order.totalRefundedSet = amount("46.66");
    Object.assign(order.fulfillments[0], {
      displayStatus: "IN_TRANSIT",
      deliveredAt: null,
    });
    const refunds = [refundAtShopify(900, "46.66", ["SUCCESS"], lines)];
    await shopify(`told/${store}`, {
      orders: [{ ...order, refunds } as object] as Told["orders"],
    });
    await copiedEarlier(caseId);
    await expect(done).toHaveAccessibleDescription(
      `Look at this first: The order does not show as delivered. Refunded or sent again before: 2 of Wool hat. $46.66 was refunded before. Make the return label in Shopify first, if you haven't yet. ${THEN}`,
      { timeout: 30_000 },
    );
    const hats = main(page).getByLabel("Wool hat", { exact: true });
    await expect(hats).toHaveValue("1");
    await expect(hats).toHaveAccessibleDescription(
      "$23.33 each, 2 bought, 2 refunded or sent again before",
    );
    await inspect(page, "finishing what the order shows already");
    await page.keyboard.press("Control+Enter");
    await expect(done).toBeFocused();
    await page.keyboard.press("Space");
    await expect(main(page)).toContainText(`Done in Shopify. ${COPY_THERE}`);
    await main(page).getByRole("link", { name: "Open the case" }).click();
    await expect(button(page, "Copy reply")).toBeVisible({ timeout: 30_000 });
    await expect(main(page)).toContainText(
      "Staff sent a return label for order 1007 in Shopify",
    );
  });

  test("what they did changes the order, and can still be said to be done", async ({
    page,
    request,
  }) => {
    test.setTimeout(150_000);
    const store = await storeWithApp();
    const order = lately();
    await shopify(`told/${store}`, { orders: [order] });
    await atOrders(page, "admin", store);
    await button(page, "Connect Shopify").click();
    await approve(page);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await confirmPolicy(page);
    const lines = [{ lineId: "100702", quantity: 2 }];
    const caseId = await drafted(page, request, store, {
      message: "Both hats of order 1007 came torn.",
      action: "replacement",
      orderNumber: 1007,
      lines,
      amountCents: null,
      clauses: ["4.1"],
      reply: "Two new hats are on their way.",
    });
    await page.goto("/asks");
    await expect(main(page)).toContainText("1 waiting", { timeout: 30_000 });
    // Staff took both hats off the bill and sent new ones.
    order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    order.totalRefundedSet = amount("46.66");
    order.returnStatus = "IN_PROGRESS";
    const refunds = [refundAtShopify(900, "46.66", ["SUCCESS"], lines)];
    await shopify(`told/${store}`, {
      orders: [{ ...order, refunds } as object] as Told["orders"],
    });
    await copiedEarlier(caseId);
    await openAsk(page);
    const RETURNING = "A return is under way for order 1007.";
    await expect(main(page)).toContainText(RETURNING, { timeout: 30_000 });

    // It is told before the button that this may be done, and by whom it can be.
    const done = button(page, "Done in Shopify");
    const SETTLED =
      "Refunded or sent again before: 2 of Wool hat. $46.66 was refunded before.";
    const MAYBE = `in Shopify first, if you haven't yet. ${THEN}`;
    const looked = `Look at this first: ${RETURNING} ${SETTLED}`;
    await expect(done).toHaveAccessibleDescription(
      `${looked} Send it again ${MAYBE}`,
    );
    await inspect(page, "a replacement that may have been sent");
    await button(page, "Change").click();
    await main(page).getByLabel("Action").selectOption("return_label");
    await expect(done).toHaveAccessibleDescription(
      `${looked} Make the return label ${MAYBE}`,
    );
    await main(page).getByLabel("Action").selectOption("store_credit");
    await field(page, "Amount").fill("5");
    await expect(done).toHaveAccessibleDescription(
      `${looked} Give $5.00 in store credit ${MAYBE}`,
    );

    // A colleague would rather only write, and the question is put again.
    await main(page).getByLabel("Action").selectOption("reply_only");
    const old = page.url();
    await button(page, "Approve reply").click();
    await expect(async () => {
      await page.goto("/asks");
      await openAsk(page);
      expect(page.url()).not.toBe(old);
    }).toPass({ timeout: 30_000 });
    await expect(main(page)).toContainText(
      "Send a replacement for order 1007 in Shopify?",
    );
    await expect(main(page)).toContainText(RETURNING);
    await expect(main(page)).not.toContainText("The shop would refuse this");
    await expect(done).toHaveAccessibleDescription(
      `${looked} Send it again ${MAYBE}`,
    );
    // Beside something that may be open, the press may not close the case.
    await askedFor(page.url().split("/").at(-1) ?? "", "not_closed");
    await page.reload();
    await expect(done).toHaveAccessibleDescription(
      `${looked} Send it again in Shopify first, if you haven't yet. Then press this. Once nothing else of the case is open, it closes the case and releases the reply.`,
    );
    const late = await page.context().newPage();
    await late.goto(page.url());
    await expect(button(late, "Done in Shopify")).toBeVisible();
    await button(page, "Change").click();
    await field(page, "Reply").fill("Two hats are in the mail.");
    await done.click();
    await expect(main(page)).toContainText("Done in Shopify.");
    await button(late, "Done in Shopify").click();
    // That somebody was first is said until the page shows the answer itself.
    await expect(main(late)).toContainText(
      / changed it and said it is done in Shopify, just now\./,
    );
    await page.goto(`/cases/${caseId}`);
    await expect(main(page)).toContainText(
      "Staff sent a replacement for order 1007 in Shopify",
      { timeout: 30_000 },
    );
  });

  test("nobody is sent there for what cannot be, and a parcel on its way is only told", async ({
    page,
    request,
  }) => {
    test.setTimeout(120_000);
    const store = await storeWithApp();
    const order = lately();
    await shopify(`told/${store}`, { orders: [order] });
    await atOrders(page, "admin", store);
    await button(page, "Connect Shopify").click();
    await approve(page);
    await expect(main(page)).toContainText(`Connected to ${store}.`);
    await confirmPolicy(page);
    const caseId = await drafted(page, request, store, {
      message: "I want to send the hat of order 1007 back.",
      action: "return_label",
      orderNumber: 1007,
      lines: [{ lineId: "100702", quantity: 1 }],
      amountCents: null,
      clauses: ["2.1"],
      reply: "Here is your label.",
    });
    await page.goto("/asks");
    await expect(main(page)).toContainText("1 waiting", { timeout: 30_000 });
    // The parcel turns out to be on its way still.
    Object.assign(order.fulfillments[0], {
      displayStatus: "IN_TRANSIT",
      deliveredAt: null,
    });
    await shopify(`told/${store}`, { orders: [order] });
    await copiedEarlier(caseId);
    await openAsk(page);
    const done = button(page, "Done in Shopify");
    await expect(done).toHaveAccessibleDescription(
      `Look at this first: The order does not show as delivered. Make the return label in Shopify first, if you haven't yet. ${THEN}`,
      { timeout: 30_000 },
    );

    // More hats than were bought: there is nothing to press.
    await threeOf(caseId);
    await page.reload();
    const THREE = "Order 1007 has 2 of Wool hat, not 3.";
    await expect(main(page).getByText(THREE)).toBeVisible();
    await expect(button(page, "Take over")).toBeVisible();
    await expect(done).toHaveCount(0);
    await expect(main(page).getByText(THEN)).toHaveCount(0);
    await inspect(page, "a label that cannot have been made");

    // Another action can be done.
    await button(page, "Change").click();
    await main(page).getByLabel("Action").selectOption("store_credit");
    await field(page, "Amount").fill("5");
    await expect(done).toHaveAccessibleDescription(
      `Give $5.00 in store credit in Shopify first. ${THEN}`,
    );

    // An undo that arrives once the case has closed.
    await done.click();
    const undo = button(page, "Undo");
    await expect(undo).toBeVisible();
    await page.route("**/asks**", async (route) => {
      if (route.request().method() === "POST")
        await new Promise((late) => setTimeout(late, 9_000));
      await route.continue();
    });
    await undo.click();
    const said = main(page).getByRole("status").first();
    await expect(said).toHaveText("Too late to undo.", { timeout: 30_000 });
    await page.goto(`/cases/${caseId}`);
    await expect(main(page)).toContainText(
      "Staff gave $5.00 in store credit in Shopify",
    );
  });
});

test("a case whose customer's words were deleted tells what was done and no more, and its question leads to it", async ({
  page,
}) => {
  const { email } = await invited(page);
  await page.getByRole("button", { name: "Open workspace" }).click();
  await expect(page).toHaveURL(/\/asks$/);
  const { gone, kept } = await blankedCase(email);

  await page.goto("/cases");
  await expect(caseRows(page)).toHaveCount(3);
  await expect(main(page)).toContainText(kept.sentence);
  await inspect(page, "Cases, one of them deleted");
  await tabTo(page, main(page).getByRole("link", { name: "Deleted" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/cases\/case1$/);
  const title = page.getByRole("heading", {
    name: /^Case closed on /,
    level: 1,
  });
  await expect(title).toBeVisible();
  await expect(main(page)).toContainText(
    /The customer’s name, address and messages were deleted from this case on \d+ \w+ \d{4}\./,
  );
  await expect(main(page)).toContainText("Refunded $24.00");
  await expect(main(page)).toContainText(/Approved byYou, \d+ \w+ \d{4}/);
  await expect(
    page.getByRole("heading", { name: "What happened" }),
  ).toHaveCount(0);
  await inspect(page, "a case whose words were deleted");

  // A link to its question, as in an old mail.
  await page.goto("/asks/case1-a1");
  await expect(page).toHaveURL(/\/cases\/case1$/);
  await expect(title).toBeVisible();

  await tabTo(page, main(page).getByRole("link", { name: "1007" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/shop\/1007$/);
  await expect(main(page)).toContainText("CustomerDeleted");
  await inspect(page, "an order of a deleted customer");
  for (const path of ["/cases", "/cases/case1", "/shop/1007"]) {
    const sent = await (await page.request.get(path)).text();
    for (const words of Object.values(gone)) expect(sent).not.toContain(words);
  }
});

test("a store that sells in rupees reads and types rupees, from its limits to a question", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const store = await storeWithApp();
  const order = inRupees(lately());
  // One tent for far more than anything costs in dollars.
  const [tent] = order.lineItems.nodes;
  tent.originalTotalSet = amount("1234567.50");
  tent.discountAllocations = [];
  tent.taxLines = [];
  order.totalPriceSet = amount("1234619.16");
  for (const paid of order.transactions) paid.amountSet = order.totalPriceSet;
  await shopify(`told/${store}`, { currency: "INR", orders: [order] });
  await atOrders(page, "admin", store);

  // Before it is connected nobody knows what its amounts are in.
  await page.goto("/limits");
  await expect(main(page)).toContainText(
    "Connect Shopify first. Limits are in your store's currency.",
  );
  await expect(main(page).getByRole("textbox")).toHaveCount(0);
  await inspect(page, "limits before a store is connected");
  await main(page).getByRole("link", { name: "Open Orders" }).click();
  await button(page, "Connect Shopify").click();
  await approve(page);
  await expect(main(page)).toContainText(`Connected to ${store}.`);

  await page.goto("/limits");
  const typed = {
    Refund: "1,50,000",
    "Store credit": "Rs. 2,500.50",
    Replacement: "150,000",
    "Cancelling an order": "₹4000",
  };
  const day = field(page, "The whole shop in a day");
  for (const it of [
    ...Object.keys(typed).map((name) => field(page, name)),
    day,
  ])
    await expect(it).toHaveValue("");
  await expect(main(page)).toContainText(
    "Set every amount to see what it would have meant.",
  );
  await inspect(page, "limits of rupees, not set yet");
  for (const [name, text] of Object.entries(typed))
    await field(page, name).fill(text);
  // An empty field is not a limit of nothing.
  await button(page, "Save limits").click();
  await expect(day).toBeFocused();
  await expect(day).toHaveAccessibleDescription(
    "In Indian rupees. Counts money. Replacements and return labels add nothing to it. Use an amount like 42.50, up to ₹1,00,00,000.",
  );
  await inspect(page, "limits of rupees with an empty field");
  await expect(main(page)).toContainText("None yet.");
  await day.fill("10,00,000");
  await button(page, "Save limits").click();
  await expect(main(page)).toContainText("Version 1 is saved.");
  await expect(main(page)).toContainText("Set for the first time.");
  await expect(field(page, "Replacement")).toHaveValue("1,50,000");
  await page.reload();
  await expect(field(page, "Refund")).toHaveValue("1,50,000");
  await expect(field(page, "Store credit")).toHaveValue("2,500.50");
  await expect(main(page)).not.toContainText("$");
  await inspect(page, "limits of rupees");

  await confirmPolicy(page);
  const caseId = await drafted(page, request, store, {
    message: "The tent of order 1007 arrived with a tear.",
    action: "refund",
    orderNumber: 1007,
    lines: [{ lineId: "100701", quantity: 1 }],
    amountCents: 123_456_750,
    clauses: ["4.1"],
    reply: "I'm sorry. ₹12,34,567.50 is on its way back to you.",
  });
  await page.goto("/asks");
  await expect(
    main(page).getByRole("heading", {
      name: "Refund ₹12,34,567.50 on order 1007?",
    }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(main(page)).toContainText(
    "₹12,34,567.50 is above the ₹1,50,000.00 limit for refunds.",
  );
  await expect(main(page)).toContainText("Refund ₹12,34,567.50 to the card");
  await expect(main(page)).not.toContainText("$");
  await inspect(page, "a question of rupees");
  // On the page of its own, which is all a phone shows, with its fields open.
  await page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: "Mara Example" })
    .click();
  await expect(page).toHaveURL(/\/asks\/ask_/);
  await inspect(page, "the page of a question of rupees");
  await button(page, "Change").click();
  await expect(field(page, "Amount")).toHaveValue("1234567.50");
  await expect(field(page, "Amount")).toHaveAccessibleDescription(
    "In Indian rupees.",
  );
  await field(page, "Amount").fill("1,00,000");
  await expect(button(page, "Approve refund of ₹1,00,000.00")).toBeVisible();
  await inspect(page, "changing a question of rupees");
  await main(page).getByLabel("Action").selectOption("store_credit");
  await expect(button(page, "Done in Shopify")).toHaveAccessibleDescription(
    /^Give ₹1,00,000\.00 in store credit in Shopify first\. /,
  );
  for (const [path, said] of [
    ["/cases", "₹12,34,567.50"],
    ["/shop/1007", "₹12,34,619.16"],
  ]) {
    await page.goto(path);
    await expect(main(page)).toContainText(said);
    await inspect(page, `${path} of rupees`);
  }
  await expect(main(page)).not.toContainText("$");
  await page.goto(`/cases/${caseId}`);
  await expect(main(page)).toContainText("Drafted a refund of ₹12,34,567.50");
});
