import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import {
  colleague,
  expect,
  nameWorkspace,
  signInAsNewPerson,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test has a shop and a key of its own. No model is connected here, so
// every ticket sent with a key goes straight to a person.
test.describe.configure({ timeout: 120_000 });

/** A press this soon after the order changed is taken for a double one. */
const READ = 1_000;
const PASSES_ON = "Your own system passes this on to the customer.";
const main = (page: Page) => page.getByRole("main");
const ask = (page: Page) => page.getByRole("article");
const button = (page: Page, name: string | RegExp) =>
  page.getByRole("button", { name, exact: true });
const field = (page: Page, name: string) =>
  ask(page).getByLabel(name, { exact: true });
const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const offered = (page: Page) => ask(page).getByRole("button").allInnerTexts();
const options = (page: Page, name: string) =>
  field(page, name).getByRole("option").allInnerTexts();
const canPick = (page: Page, name: string) =>
  field(page, name).locator("option:enabled").allInnerTexts();

/** A new shop with a key, which only ever goes back to the shop itself. */
async function shopWithKey(page: Page) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto("/keys");
  await main(page).getByRole("textbox", { name: "Name" }).fill("Till");
  await button(page, "Make a key").click();
  const key = await main(page)
    .getByRole("textbox", { name: /^Key “/ })
    .inputValue();
  return { email, key };
}
async function send(
  request: APIRequestContext,
  key: string,
  data: { from: string; subject: string; message: string },
) {
  const sent = await request.post("/api/v1/tickets", {
    headers: {
      authorization: `Bearer ${key}`,
      "idempotency-key": randomUUID(),
    },
    data,
  });
  expect(sent.status()).toBe(201);
  return ((await sent.json()) as { id: string }).id;
}
/** Opens the one ask that waits. */
async function openAsk(page: Page, customer: string) {
  await page.goto("/asks");
  const link = page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: customer });
  await expect(link).toBeVisible({ timeout: 30_000 });
  await link.click();
  await expect(heading(page)).toHaveText(
    "No model is connected here, so this one is yours.",
  );
}
/** Longer than the page waits before it looks again by itself. */
const lookedAgain = (page: Page) =>
  page.waitForResponse(
    (r) => r.headers()["content-type"] === "text/x-component",
  );

test("a ticket is refunded by hand with two of three items, stopped, and sent for another order", async ({
  page,
  request,
}) => {
  const { key } = await shopWithKey(page);
  const id = await send(request, key, {
    from: "rory.r@example.com",
    subject: "Order 11032",
    message:
      "One pack cover and the shirt came torn. My friend has order 10482, by the way.",
  });
  await openAsk(page, "Rory R.");
  expect(await offered(page)).toEqual(["Finish it yourself", "Take over"]);
  // Nothing was drafted, so there is no empty heading for it.
  await expect(ask(page).getByRole("heading", { level: 2 })).toHaveText([
    "Why I stopped",
    "Their message",
  ]);

  await button(page, "Finish it yourself").click();
  await expect(field(page, "Action")).toBeFocused();
  await expect(field(page, "Action")).toHaveValue("reply_only");
  await field(page, "Action").selectOption("Refund");
  // The sender's own orders: the one they named, then the newest. Not a friend's.
  expect((await options(page, "Order")).map((o) => o.slice(0, 5))).toEqual([
    "Choos",
    "11032",
    "11189",
    "11135",
    "10937",
    "10643",
    "10204",
  ]);

  // What is missing is said beside its field, and nothing is sent.
  const posted: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"])
      posted.push(r.url());
  });
  const approve = () => ask(page).locator('[data-key="approve"]').click();
  await expect(ask(page).locator('[data-key="approve"]')).toHaveText(
    "Approve refund",
  );
  await approve();
  await expect(field(page, "Order")).toBeFocused();
  await expect(field(page, "Order")).toHaveAccessibleDescription(
    "Choose an order.",
  );
  await field(page, "Order").selectOption({ index: 1 });
  await approve();
  await expect(field(page, "Pack rain cover")).toBeFocused();
  await expect(field(page, "Pack rain cover")).toHaveAccessibleDescription(
    "Choose at least one item. $18.00 each, 2 of 2 left",
  );
  expect(await options(page, "Pack rain cover")).toEqual(["0", "1", "2"]);
  await field(page, "Pack rain cover").selectOption("1");
  await field(page, "Trail shirt").selectOption("1");
  await expect(field(page, "Amount")).toHaveValue("57.00");
  await field(page, "Amount").fill("80");
  await approve();
  await expect(field(page, "Amount")).toBeFocused();
  await expect(field(page, "Amount")).toHaveAccessibleDescription(
    "In US dollars. At most $75.00 is left to refund.",
  );
  // An amount was meant for its order. Another one starts anew.
  await field(page, "Order").selectOption({ index: 2 });
  await field(page, "Order").selectOption({ index: 1 });
  await expect(field(page, "Amount")).toHaveValue("57.00");
  await field(page, "Amount").fill("50");
  await approve();
  await expect(field(page, "Reply")).toBeFocused();
  await expect(field(page, "Reply")).toHaveAccessibleDescription(
    `Write the reply first. ${PASSES_ON}`,
  );
  await inspect(page, "finishing a ticket by hand");
  await field(page, "Reply").fill("$50.00 is on its way back to you.");
  expect(posted).toEqual([]);

  // The page looks again by itself, and Cancel only puts the form away.
  await lookedAgain(page);
  await button(page, "Cancel").click();
  await expect(button(page, "Finish it yourself")).toBeFocused();
  await expect(field(page, "Reply")).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(field(page, "Reply")).toHaveValue(
    "$50.00 is on its way back to you.",
  );
  await expect(field(page, "Trail shirt")).toHaveValue("1");
  await inspect(page, "a ticket about to be finished");

  await button(page, "Approve refund of $50.00 for order 11032").click();
  await expect(page.getByText(/^Refunding \$50\.00 in \d s$/)).toBeVisible();
  expect(posted).toHaveLength(1);
  await button(page, "Undo").click();
  await expect(page.getByText("Stopped. Nothing was refunded.")).toBeVisible();

  // It is asked again, with what this person chose as the draft. No agent would
  // read a no.
  await page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: /^You stopped this before it went out\./ })
    .click({ timeout: 30_000 });
  await expect(heading(page)).toHaveText(/^You stopped this/);
  expect(await offered(page)).toEqual([
    "Approve refund of $50.00 for order 11032",
    "Change",
    "Take over",
  ]);
  const over = ask(page).getByRole("heading", { level: 2 }).last();
  await expect(over).toHaveText("What was stopped");
  await inspect(page, "what was stopped");

  // Change opens the same form, filled, so the order can be put right too.
  await button(page, "Change").click();
  await expect(field(page, "Action")).toBeFocused();
  await expect(over).toHaveText("Finish it yourself");
  await expect(field(page, "Action")).toHaveValue("refund");
  await expect(field(page, "Order")).toHaveValue("11032");
  await expect(field(page, "Pack rain cover")).toHaveValue("1");
  await expect(field(page, "Trail shirt")).toHaveValue("1");
  await expect(field(page, "Amount")).toHaveValue("50.00");
  await expect(field(page, "Reply")).toHaveValue(
    "$50.00 is on its way back to you.",
  );
  await inspect(page, "the form filled again");
  await field(page, "Order").selectOption("10937");
  await field(page, "Gill 26 day pack").selectOption("1");
  await expect(field(page, "Amount")).toHaveValue("69.00");
  await field(page, "Reply").fill("$69.00 is on its way back to you.");
  await button(page, "Approve refund of $69.00 for order 10937").click();
  await expect(page.getByText(/^Refunding \$69\.00 in \d s$/)).toBeVisible();

  await page.goto(`/cases/${id}`);
  const steps = main(page).getByRole("list", { name: "What happened" });
  await expect(steps).toContainText("Refunded $69.00", { timeout: 30_000 });
  await expect(steps).toContainText("You chose a refund of $50.00");
  await expect(steps).toContainText("$69.00 is on its way back to you.");
  await expect(steps).not.toContainText("Refunded $50.00");
  await expect(steps.getByText(PASSES_ON)).toHaveCount(1);
  await inspect(page, "a case finished by hand");

  const read = await request.get(`/api/v1/cases/${id}`, {
    headers: { authorization: `Bearer ${key}` },
  });
  expect(await read.json()).toMatchObject({
    state: "closed",
    action: { amountCents: 6900, orderNumber: 10937 },
    reply: "$69.00 is on its way back to you.",
  });
  // The order it was about first is as it was.
  await page.goto("/shop/11032");
  await expect(main(page)).not.toContainText("$50.00");
});

test("an order that changes under the form is looked at again before anything goes out", async ({
  page,
  request,
}) => {
  const { key } = await shopWithKey(page);
  const ticket = (subject: string) =>
    send(request, key, {
      from: "rory.r@example.com",
      subject,
      message: "Something is wrong with order 11032.",
    });
  const id = await ticket("The first");
  await openAsk(page, "Rory R.");
  await button(page, "Finish it yourself").click();
  await field(page, "Action").selectOption("Refund");
  await field(page, "Order").selectOption("11032");
  await field(page, "Pack rain cover").selectOption("1");
  await field(page, "Trail shirt").selectOption("1");
  await field(page, "Amount").fill("57");
  await field(page, "Reply").fill("$57.00 is on its way back to you.");

  // Another ticket replaces an item of the same order, which refunds nothing.
  const other = await page.context().newPage();
  const replace = async (subject: string, item: string) => {
    const id = await ticket(subject);
    await expect(async () => {
      await other.goto("/asks");
      await other
        .getByRole("navigation", { name: "Asks" })
        .getByRole("link", { name: "No model is connected" })
        .last()
        .click();
      await expect(ask(other)).toContainText(subject, { timeout: 2_000 });
    }).toPass({ timeout: 30_000 });
    await button(other, "Finish it yourself").click();
    await field(other, "Action").selectOption("Replacement");
    await field(other, "Order").selectOption("11032");
    await field(other, item).selectOption("1");
    await field(other, "Reply").fill("A new one is on its way.");
    await button(other, "Approve replacement for order 11032").click();
    await expect(button(other, "Undo")).toBeVisible();
    await other.goto(`/cases/${id}`);
    await expect(
      main(other).getByRole("list", { name: "What happened" }),
    ).toContainText("Sent a replacement", { timeout: 30_000 });
  };
  await replace("The second", "Trail shirt");
  await page.bringToFront();
  await expect(ask(page)).toContainText("0 of 1 left", { timeout: 30_000 });

  // Held down, it presses once: what the first press led to can be read.
  await expect(
    button(page, "Approve refund of $57.00 for order 11032"),
  ).toBeVisible();
  await page.keyboard.down("Control");
  for (let i = 0; i < 30; i++) await page.keyboard.down("Enter");
  await expect(field(page, "Order")).toBeFocused();
  for (let i = 0; i < 5; i++) await page.keyboard.down("Enter");
  await page.keyboard.up("Enter");
  // Nor do two quick presses get past it.
  await page.keyboard.press("Enter");
  await page.keyboard.up("Control");
  await expect(field(page, "Order")).toHaveAccessibleDescription(
    "Order 11032 changed since you filled this in. 1 more of Trail shirt was refunded or replaced. Look again at the items, the amount and the reply. $75.00 paid",
  );
  await expect(button(page, "Undo")).toHaveCount(0);
  await expect(field(page, "Amount")).toHaveValue("57");
  await expect(field(page, "Reply")).toHaveValue(
    "$57.00 is on its way back to you.",
  );
  await inspect(page, "an order that changed under the form");
  await page.waitForTimeout(READ);
  await field(page, "Amount").fill("18");
  await field(page, "Reply").fill("$18.00 is on its way back to you.");
  await button(page, "Approve refund of $18.00 for order 11032").click();
  await expect(page.getByText(/^Refunding \$18\.00 in \d s$/)).toBeVisible();
  await button(page, "Undo").click();
  await expect(page.getByText("Stopped. Nothing was refunded.")).toBeVisible();

  // The first choice was about 11032, so a change there stops a switch too.
  await page
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: /^You stopped this before it went out\./ })
    .click({ timeout: 30_000 });
  await button(page, "Change").click();
  await field(page, "Order").selectOption("10937");
  await field(page, "Gill 26 day pack").selectOption("1");
  await field(page, "Reply").fill("$69.00 is on its way back to you.");
  await replace("The third", "Pack rain cover");
  await page.bringToFront();
  const send69 = button(page, "Approve refund of $69.00 for order 10937");
  await send69.click();
  const said = ask(page).getByRole("alert");
  await expect(said).toContainText(
    "Order 11032 changed while this waited, so nothing was sent.",
  );
  await expect(said).toContainText("1 more of Pack rain cover was refunded");
  await expect(said).toContainText("what you filled in is kept.");
  await page
    .getByRole("link", { name: "Open the newer question" })
    .click({ timeout: 30_000 });
  await expect(heading(page)).toHaveText(/order 11032/);
  await button(page, "Change").click();
  await expect(field(page, "Order")).toHaveValue("10937");
  await expect(field(page, "Gill 26 day pack")).toHaveValue("1");
  await expect(field(page, "Reply")).toHaveValue(
    "$69.00 is on its way back to you.",
  );
  await send69.click();
  await expect(page.getByText(/^Refunding \$69\.00 in \d s$/)).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await request.get(`/api/v1/cases/${id}`, {
            headers: { authorization: `Bearer ${key}` },
          })
        ).json(),
      { timeout: 30_000 },
    )
    .toMatchObject({
      state: "closed",
      action: { amountCents: 6900, orderNumber: 10937 },
    });
});

test("store credit from another ticket is seen by a page that did not look again", async ({
  page,
  request,
}) => {
  const { key } = await shopWithKey(page);
  const ticket = (subject: string) =>
    send(request, key, {
      from: "rory.r@example.com",
      subject,
      message: "The day pack of order 10937 came torn.",
    });
  const id = await ticket("The first");
  await openAsk(page, "Rory R.");
  const at = page.url();
  await button(page, "Finish it yourself").click();
  await field(page, "Action").selectOption("Refund");
  await field(page, "Order").selectOption("10937");
  await field(page, "Gill 26 day pack").selectOption("1");
  await field(page, "Reply").fill("$69.00 is on its way back to you.");
  // A page that nobody looks at stops looking itself.
  await page.evaluate(() =>
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    }),
  );

  const other = await page.context().newPage();
  const second = await ticket("The second");
  await other.goto("/asks");
  await other
    .getByRole("navigation", { name: "Asks" })
    .getByRole("link", { name: "No model is connected" })
    .nth(1)
    .click({ timeout: 30_000 });
  await expect(ask(other)).toContainText("The second");
  await button(other, "Finish it yourself").click();
  await field(other, "Action").selectOption("Store credit");
  await field(other, "Order").selectOption("10937");
  await field(other, "Amount").fill("69");
  await field(other, "Reply").fill("You have $69.00 in store credit.");
  await button(other, "Approve store credit of $69.00 for order 10937").click();
  await expect(button(other, "Undo")).toBeVisible();
  await other.goto(`/cases/${second}`);
  await expect(
    main(other).getByRole("list", { name: "What happened" }),
  ).toContainText("Gave $69.00 in store credit", { timeout: 30_000 });

  const approve = button(page, "Approve refund of $69.00 for order 10937");
  await approve.dblclick();
  await expect(field(page, "Order")).toBeFocused();
  await expect(field(page, "Order")).toHaveAccessibleDescription(
    "Order 10937 changed since you filled this in. $69.00 in store credit was given. Look again at the items, the amount and the reply. $138.00 paid, $69.00 in store credit before",
  );
  await page.waitForTimeout(READ);
  await expect(button(page, "Undo")).toHaveCount(0);
  // The same question, with all that was typed.
  expect(page.url()).toBe(at);
  await expect(field(page, "Gill 26 day pack")).toHaveValue("1");
  await expect(field(page, "Reply")).toHaveValue(
    "$69.00 is on its way back to you.",
  );
  await field(page, "Amount").fill("5");
  await field(page, "Reply").fill("$5.00 is on its way back to you.");
  await button(page, "Approve refund of $5.00 for order 10937").click();
  await expect(page.getByText(/^Refunding \$5\.00 in \d s$/)).toBeVisible();
  await expect
    .poll(
      async () =>
        (
          await request.get(`/api/v1/cases/${id}`, {
            headers: { authorization: `Bearer ${key}` },
          })
        ).json(),
      { timeout: 30_000 },
    )
    .toMatchObject({ state: "closed", action: { amountCents: 500 } });
  await other.close();

  // Whoever decides next sees both, in the form and on the order's page.
  const third = await page.context().newPage();
  await ticket("The third");
  await openAsk(third, "Rory R.");
  await button(third, "Finish it yourself").click();
  await field(third, "Action").selectOption("Store credit");
  await field(third, "Order").selectOption("10937");
  await expect(field(third, "Order")).toHaveAccessibleDescription(
    "$138.00 paid, $5.00 refunded before, $69.00 in store credit before",
  );
  await inspect(third, "an order that had store credit");
  // One that had none does not speak of it.
  await field(third, "Order").selectOption("11032");
  await expect(field(third, "Order")).toHaveAccessibleDescription(
    "$75.00 paid",
  );
  await third.goto("/shop/10937");
  const sums = main(third).getByRole("rowheader");
  await expect(sums).toHaveText(["Total", "Refunded", "Store credit"]);
  await expect(
    main(third).getByRole("row", { name: "Store credit" }),
  ).toContainText("$69.00");
  await inspect(third, "the page of an order that had store credit");
  await third.goto("/shop/11032");
  await expect(sums).toHaveText(["Total"]);
});

test("a stranger's ticket gets a reply, by keyboard", async ({
  page,
  request,
}) => {
  const { key } = await shopWithKey(page);
  const id = await send(request, key, {
    from: "kim@example.com",
    subject: "Order 11032",
    message: "Where is order 11032?",
  });
  await openAsk(page, "kim@example.com");
  await page.keyboard.press("c");
  await expect(field(page, "Action")).toBeFocused();
  expect(await options(page, "Action")).toEqual(["Reply only"]);
  await expect(field(page, "Action")).toHaveAccessibleDescription(
    "This address belongs to no customer, so there is no order to change.",
  );
  await inspect(page, "a stranger's ticket");
  await page.keyboard.press("Tab");
  await expect(field(page, "Reply")).toBeFocused();
  await page.keyboard.type("Which address did you order with?");
  await page.keyboard.press("Tab");
  await expect(button(page, "Approve reply")).toBeFocused();
  // A stray press sends nothing.
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Press Ctrl+Enter or ⌘+Enter to approve."),
  ).toBeVisible();
  await page.keyboard.press("Control+Enter");
  // Shepley writes to nobody: the shop's own system does.
  await expect(
    page.getByText(/^Closing the case with this reply in \d s$/),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/asks$/);

  await page.goto(`/cases/${id}`);
  await expect(main(page).getByText(PASSES_ON)).toBeVisible({
    timeout: 30_000,
  });
  await expect(main(page)).toContainText(
    "You chose a reply without changing anything",
  );
  await expect(main(page)).toContainText("Which address did you order with?");
});

test("an order offers what it can take, and someone else can be first", async ({
  page,
  request,
  browser,
}) => {
  const { email, key } = await shopWithKey(page);
  await send(request, key, {
    from: "rory.r@example.com",
    subject: "Stop it",
    message: "Please cancel my last order.",
  });
  await openAsk(page, "Rory R.");
  await button(page, "Finish it yourself").click();
  await field(page, "Action").selectOption("Cancel the order");
  // Only one of them has not left yet.
  expect((await canPick(page, "Order")).map((o) => o.slice(0, 5))).toEqual([
    "Choos",
    "11189",
  ]);
  const packed = (await options(page, "Order"))[1];
  await field(page, "Order").selectOption(packed);
  await expect(field(page, "Amount")).toHaveCount(0);
  await expect(ask(page)).toContainText(
    "$170.00, all that is left on the order",
  );
  await field(page, "Reply").fill("It is cancelled.");
  await expect(
    button(page, "Approve cancelling order 11189 and refunding $170.00"),
  ).toBeVisible();

  const other = await colleague(browser, email, "approver");
  await openAsk(other, "Rory R.");
  await button(other, "Finish it yourself").click();
  await field(other, "Reply").fill("We are on it.");
  // The first page has not looked again yet when it presses.
  await page.evaluate(() =>
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "hidden",
    }),
  );
  await button(other, "Approve reply").click();
  await expect(other.getByRole("button", { name: "Undo" })).toBeVisible();
  await button(page, /^Approve cancelling/).click();
  await expect(
    ask(page)
      .getByText(/ finished this /)
      .first(),
  ).toBeVisible();
  await expect(button(page, /^Approve/)).toHaveCount(0);
  await other.context().close();
});
