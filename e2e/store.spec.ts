import { execFile } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type { APIRequestContext, Page } from "@playwright/test";
import { crewModels, type Role } from "../src/crew/models";
import type { Proposal } from "../src/shop/actions";
import { amount, inRupees, lately } from "../tests/helpers/shopify";
import {
  answers,
  copiedEarlier,
  expect,
  newEmail,
  signedInADayAgo,
  signInAsNewPerson,
  tabTo,
  test,
} from "./fixtures";
import { inspect } from "./inspect";
import { refundAtShopify, type Told } from "./shopify-stand-in";

/** Runs `pnpm invite` with these words, without pnpm. */
async function invite(...words: string[]) {
  const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
  const [, ...given] = scripts.invite.split(" ");
  await promisify(execFile)(process.execPath, [...given, ...words]);
}
/** One store has one workspace, and each test needs its own. This one has no app. */
const newStore = () => `example-store-${randomUUID()}.myshopify.com`;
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
/** Someone signed in who is invited for a store of their own, on the welcome screen. */
async function invited(page: Page, role = "admin", store = newStore()) {
  const email = newEmail();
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
      ["Orders", "/shop", "Shepley isn't set up for this store yet."],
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
      "The app was removed in Shopify. The names, addresses and messages here are deleted within three days of that, unless you connect again.",
    );
    await inspect(page, "a store whose app was removed");

    // Someone who is no admin sees how it stands, and nothing to press.
    const context = await browser.newContext({
      extraHTTPHeaders: { "x-forwarded-for": `10.8.${randomInt(256)}.7` },
    });
    const other = await context.newPage();
    await atOrders(other, "approver", store);
    await expect(main(other)).toContainText("The app was removed in Shopify.");
    await expect(main(other)).toContainText("An admin connects it.");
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
  await page.goto(`/cases/${caseId}`);
  await expect(main(page)).toContainText("It arrived five days ago.");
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
  const field = (name: string) =>
    main(page).getByRole("textbox", { name, exact: true });
  const typed = {
    Refund: "1,50,000",
    "Store credit": "Rs. 2,500.50",
    Replacement: "150,000",
    "Cancelling an order": "₹4000",
  };
  const day = field("The whole shop in a day");
  for (const it of [...Object.keys(typed).map(field), day])
    await expect(it).toHaveValue("");
  await expect(main(page)).toContainText(
    "Set every amount to see what it would have meant.",
  );
  await inspect(page, "limits of rupees, not set yet");
  for (const [name, text] of Object.entries(typed))
    await field(name).fill(text);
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
  await expect(field("Replacement")).toHaveValue("1,50,000");
  await page.reload();
  await expect(field("Refund")).toHaveValue("1,50,000");
  await expect(field("Store credit")).toHaveValue("2,500.50");
  await expect(main(page)).not.toContainText("$");
  await inspect(page, "limits of rupees");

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
  await expect(field("Amount")).toHaveValue("1234567.50");
  await expect(field("Amount")).toHaveAccessibleDescription(
    "In Indian rupees.",
  );
  await field("Amount").fill("1,00,000");
  await expect(button(page, "Approve refund of ₹1,00,000.00")).toBeVisible();
  await inspect(page, "changing a question of rupees");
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
