import { randomUUID } from "node:crypto";
import type { APIRequestContext, Page } from "@playwright/test";
import {
  ACCOUNT,
  addKeys,
  askForLink,
  colleague,
  expect,
  followLink,
  linkFor,
  nameWorkspace,
  setRole,
  signedInADayAgo,
  signInAsNewPerson,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test makes its keys in its own shop.
test.describe.configure({ timeout: 120_000 });

// A failing assertion prints what it was given, so a key is only ever asked
// about as yes or no.
const isKey = (text: string) => /^shp_[A-Za-z0-9_-]{43}$/.test(text);

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
const name = (page: Page) => main(page).getByRole("textbox", { name: "Name" });
/** The field that shows a key just made. */
const shown = (page: Page) =>
  main(page).getByRole("textbox", { name: /^Key “/ });
const list = (page: Page) =>
  main(page).getByRole("region", { name: "This shop's keys" });
const listHeading = (page: Page) =>
  main(page).getByRole("heading", { name: "This shop's keys" });
const active = (page: Page) =>
  list(page).getByRole("list", { name: "Active" }).getByRole("listitem");
const revoked = (page: Page) =>
  list(page).getByRole("list", { name: "Revoked" }).getByRole("listitem");
const ONCE =
  "This is the only time it's shown. Keep it where your system keeps its passwords.";
const NO_KEY =
  "No key came back. One may have been made that nobody has seen. Reload the page, and if it is in the list, revoke it.";
const ELSEWHERE =
  "You are signed in to another workspace now. Reload the page to see its keys.";
/** The days it was while the test ran: one, or two around midnight. */
const today = () =>
  new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date());

async function newShop(page: Page) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto("/keys");
  return email;
}
async function guestShop(page: Page) {
  await page.goto("/sign-in");
  await page.getByRole("button", { name: "Open a guest shop" }).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  const session = await page.request.get("/api/auth/get-session");
  const { user } = (await session.json()) as { user: { email: string } };
  return user.email;
}
/** Makes a key and gives it back, still on the screen. */
async function make(page: Page, called = "Till") {
  await name(page).fill(called);
  await button(page, "Make a key").click();
  await expect(shown(page)).toBeFocused();
  const key = await shown(page).inputValue();
  expect(isKey(key)).toBe(true);
  return key;
}
/** Whether a key can be found in the page, its source or what the browser keeps. */
const left = (page: Page, key: string) =>
  page.evaluate(async (key) => {
    const fields = [...document.querySelectorAll("input, textarea")];
    const kept = [
      document.documentElement.outerHTML,
      ...fields.map((f) => (f as HTMLInputElement).value),
      location.href,
      document.title,
      document.cookie,
      JSON.stringify(history.state),
      JSON.stringify({ ...localStorage, ...sessionStorage }),
      await (await fetch(location.href)).text(),
    ];
    return kept.some((text) => text.includes(key));
  }, key);
const send = (request: APIRequestContext, key: string) =>
  request.post("/api/v1/tickets", {
    headers: {
      authorization: `Bearer ${key}`,
      "idempotency-key": randomUUID(),
    },
    data: {
      from: "kim@example.com",
      subject: "Torn hat",
      message: "It came torn.",
    },
  });
/** Counts what the page asks of the server at a press. */
function countSent(page: Page) {
  const sent: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) sent.push(r.url());
  });
  return sent;
}
/** No reply to a press reaches this page, whatever came of it. */
const loseReplies = (page: Page) =>
  page.route("**/keys", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });

test("an admin makes a key, sends a ticket with it, and stops it", async ({
  page,
  context,
  request,
}) => {
  const before = today();
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  const menu = page.getByRole("navigation", { name: "Main" });
  await menu.getByRole("link", { name: "Settings" }).click();
  const settings = page.getByRole("navigation", { name: "Settings" });
  await settings.getByRole("link", { name: "API keys" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("API keys");
  await expect(page).toHaveTitle(/^API keys/);
  for (const link of [
    menu.getByRole("link", { name: "Settings" }),
    settings.getByRole("link", { name: "API keys" }),
  ])
    await expect(link).toHaveAttribute("aria-current", "page");
  await expect(main(page)).toContainText(
    "A key lets your own system send tickets and read what came of them. It can't answer a question, change a limit or see anything else.",
  );
  await expect(main(page)).toContainText(
    "A key belongs to the shop and works until it is revoked, even when its maker has left.",
  );
  // In another tab, or a key that is on the screen would be lost.
  const docs = main(page).getByRole("link", { name: "How to use a key" });
  await expect(docs).toHaveAttribute("href", "/docs/api");
  await expect(docs).toHaveAttribute("target", "_blank");
  await expect(list(page)).toContainText("No keys yet.");

  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  const key = await make(page, "  Till  ");
  await expect(name(page)).toHaveCount(0);
  await expect(shown(page)).toHaveAccessibleName("Key “Till”");
  await expect(shown(page)).toHaveAccessibleDescription(ONCE);
  await expect(main(page).getByText("Copied.", { exact: true })).toHaveCount(0);
  await button(page, "Copy").click();
  await expect(main(page).getByText("Copied.", { exact: true })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied === key).toBe(true);
  // It is in the list at once, by its first characters alone.
  await expect(active(page)).toHaveCount(1);
  await expect(active(page)).toContainText(`Till${key.slice(0, 12)}…`);
  await expect(active(page)).toContainText(/Made by you, \d/);
  // Whether it was tried out meanwhile is not known here.
  await expect(active(page)).not.toContainText("used");
  await inspect(page, "a key just made");

  await button(page, "Done").click();
  await expect(shown(page)).toHaveCount(0);
  await expect(listHeading(page)).toBeFocused();
  await expect(name(page)).toHaveValue("");
  await expect(active(page)).toHaveCount(1);
  await expect(active(page)).toContainText("Never used");
  expect(await left(page, key)).toBe(false);
  await page.reload();
  await expect(active(page)).toContainText("Never used");
  expect(await left(page, key)).toBe(false);

  expect((await send(request, key)).status()).toBe(201);
  await page.reload();
  await expect(active(page)).toContainText(
    new RegExp(`Last used (${before}|${today()})`),
  );
  await expect(active(page)).not.toContainText("Never used");
  await page.goto("/asks");
  await expect(
    page.getByRole("navigation", { name: "Asks" }).getByRole("link"),
  ).toContainText("kim@example.com", { timeout: 30_000 });

  await page.goto("/keys");
  await button(page, "Revoke “Till”").click();
  await expect(active(page)).toContainText(
    "Systems that use “Till” stop at once.",
  );
  await expect(button(page, "Keep it")).toBeFocused();
  await inspect(page, "a key about to be revoked");
  await button(page, "Keep it").click();
  await expect(button(page, "Revoke “Till”")).toBeFocused();
  expect((await send(request, key)).status()).toBe(201);

  await button(page, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(listHeading(page)).toBeFocused();
  await expect(list(page).getByRole("status")).toHaveText(
    "“Till” is revoked. Whatever still uses it is refused.",
  );
  expect((await send(request, key)).status()).toBe(401);
  await expect(revoked(page)).toHaveCount(1);
  await expect(revoked(page)).toContainText(
    new RegExp(`Revoked (${before}|${today()})`),
  );
  await expect(active(page)).toHaveCount(0);
  await expect(list(page)).toContainText("No active keys.");
  await expect(list(page).getByRole("button")).toHaveCount(0);
  await inspect(page, "a key just revoked");
});

test("a key that is on the screen is gone after leaving the page", async ({
  page,
}) => {
  await newShop(page);
  // Inside the app, and back with the browser's own button.
  const first = await make(page, "First");
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Limits" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Limits");
  expect(await left(page, first)).toBe(false);
  await page.goBack();
  await expect(name(page)).toHaveValue("");
  expect(await left(page, first)).toBe(false);
  await expect(active(page)).toHaveCount(1);

  // Left before the reply came: nobody saw that one, and the list says it is there.
  await loseReplies(page);
  await name(page).fill("Unseen");
  const made = page.waitForRequest((r) => r.method() === "POST");
  await button(page, "Make a key").click();
  await made;
  await page
    .getByRole("navigation", { name: "Settings" })
    .getByRole("link", { name: "Limits" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Limits");
  await page.unrouteAll({ behavior: "wait" });
  await page.goBack();
  await expect(shown(page)).toHaveCount(0);
  await expect(active(page).first()).toContainText("Unseen");

  // Another document, and back.
  const second = await make(page, "Second");
  await page.goto("/privacy");
  await page.goBack();
  await expect(name(page)).toHaveValue("");
  expect(await left(page, second)).toBe(false);

  // A browser that keeps the page as it is for its back button. This one is
  // started without that, so the page is only told.
  const third = await make(page, "Third");
  const kept = await page.evaluate((key) => {
    dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    return [...document.querySelectorAll("textarea")].some(
      (field) => field.value === key,
    );
  }, third);
  expect(kept).toBe(false);
  await expect(shown(page)).toHaveCount(0);
  await expect(active(page)).toHaveCount(4);
});

test("a key that is revoked while it is on the screen is not offered any more", async ({
  page,
}) => {
  await newShop(page);
  await make(page);
  await button(page, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(listHeading(page)).toBeFocused();
  await expect(shown(page)).toHaveCount(0);
  await expect(name(page)).toBeVisible();
});

test("a key that is revoked elsewhere is taken off the screen, with the reason", async ({
  page,
}) => {
  await newShop(page);
  const key = await make(page);
  const other = await page.context().newPage();
  await other.goto("/keys");
  await button(other, "Revoke “Till”").click();
  await button(other, "Revoke it").click();
  await expect(revoked(other)).toHaveCount(1);

  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(revoked(page)).toHaveCount(1);
  await expect(shown(page)).toHaveCount(0);
  const why = main(page).getByRole("status").filter({ hasText: "Till" });
  await expect(why).toHaveText(
    "“Till” was revoked from another page, so it is not shown any more.",
  );
  expect(await left(page, key)).toBe(false);
  await inspect(page, "a key revoked elsewhere");
  // The next one takes the place of the sentence.
  await make(page, "Office");
  await expect(why).toHaveCount(0);
});

test("where the clipboard refuses, the page does not say Copied", async ({
  page,
}) => {
  await newShop(page);
  await page.evaluate(() => {
    const refuses = { writeText: () => Promise.reject(new Error("no")) };
    Object.defineProperty(navigator, "clipboard", { get: () => refuses });
  });
  const key = await make(page);
  await button(page, "Copy").click();
  await expect(
    main(page).getByText(
      "It couldn't be copied. The key is selected, so copy it by hand.",
    ),
  ).toBeVisible();
  await expect(main(page).getByText("Copied.", { exact: true })).toHaveCount(0);
  await expect(shown(page)).toBeFocused();
  const selected = await shown(page).evaluate((el) => {
    const { value, selectionStart, selectionEnd } = el as HTMLTextAreaElement;
    return value.slice(selectionStart, selectionEnd);
  });
  expect(selected === key).toBe(true);
  await inspect(page, "a key that could not be copied");
});

test("a name that cannot be used is refused beside its field, whole, and nothing is sent", async ({
  page,
}) => {
  await newShop(page);
  const sent = countSent(page);
  for (const [text, problem] of [
    ["", "Give it a name first."],
    ["   ", "Give it a name first."],
    ["a".repeat(61), "Use up to 60 characters."],
  ]) {
    await name(page).fill(text);
    await button(page, "Make a key").click();
    await expect(name(page)).toBeFocused();
    await expect(name(page)).toHaveAttribute("aria-invalid", "true");
    await expect(name(page)).toHaveAccessibleDescription(problem);
    await expect(name(page)).toHaveValue(text);
  }
  await inspect(page, "a key without a usable name");
  expect(sent).toEqual([]);
  // As long as a name may be, in one word: it fits a phone.
  await make(page, "M".repeat(60));
  await inspect(page, "a key with the longest name");
  await button(page, "Done").click();
  await button(page, `Revoke “${"M".repeat(60)}”`).click();
  await inspect(page, "revoking the longest name");
});

test("a second press makes no second key, and does not put the first one away", async ({
  page,
}) => {
  // Where the buttons of the form and of the key lie over each other.
  await page.setViewportSize({ width: 375, height: 900 });
  await newShop(page);
  await name(page).fill("Till");
  const sent = countSent(page);
  const box = await button(page, "Make a key").boundingBox();
  if (!box) throw new Error("no button");
  const press = () =>
    page.mouse.click(box.x + box.width - 3, box.y + box.height / 2);
  await press();
  await press();
  await expect(shown(page)).toBeVisible();
  await press();
  await expect(shown(page)).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(shown(page)).toBeVisible();
  expect(sent).toHaveLength(1);
  await page.reload();
  await expect(active(page)).toHaveCount(1);
});

test("while a key is being made, the button says so", async ({ page }) => {
  await newShop(page);
  let reply = () => {};
  const held = new Promise<void>((resolve) => {
    reply = resolve;
  });
  await page.route("**/keys", async (route) => {
    if (route.request().method() === "POST") await held;
    await route.continue();
  });
  await name(page).fill("Till");
  await button(page, "Make a key").click();
  await expect(button(page, "Making…")).toBeFocused();
  await expect(button(page, "Making…")).toBeDisabled();
  reply();
  await expect(shown(page)).toBeFocused();
});

test("two tabs revoke the same key: the second hears that it is already revoked", async ({
  page,
}) => {
  await newShop(page);
  await make(page);
  const other = await page.context().newPage();
  await other.goto("/keys");
  for (const tab of [page, other]) await button(tab, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(revoked(page)).toHaveCount(1);
  const day = await revoked(page).innerText();
  await button(other, "Revoke it").click();
  await expect(list(other).getByRole("status")).toHaveText(
    "“Till” was already revoked.",
  );
  await expect(listHeading(other)).toBeFocused();
  await expect(revoked(other)).toHaveCount(1);
  expect(await revoked(other).innerText()).toBe(day);
  await expect(active(other)).toHaveCount(0);
});

test("a screen of one shop makes and revokes nothing in another", async ({
  page,
}) => {
  await newShop(page);
  await make(page, "Mine");
  await button(page, "Done").click();
  // Someone else's shop, in the same browser.
  await page.context().clearCookies();
  const tab = await page.context().newPage();
  await newShop(tab);

  await name(page).fill("Till");
  await button(page, "Make a key").click();
  const said = main(page).getByRole("alert").filter({ hasText: ELSEWHERE });
  await expect(said).toBeFocused();
  await expect(shown(page)).toHaveCount(0);
  await expect(name(page)).toHaveValue("Till");
  await button(page, "Revoke “Mine”").click();
  await button(page, "Revoke it").click();
  await expect(active(page).getByRole("alert")).toHaveText(ELSEWHERE);
  await tab.reload();
  await expect(list(tab)).toContainText("No keys yet.");
  // Up to date, the page is the other shop's, and shows nothing of the first.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(list(page)).toContainText("No keys yet.");
  await expect(name(page)).toHaveValue("");
  await expect(said).toHaveCount(0);
});

test("a guest has one key at a time, and hears that it stops when the shop closes", async ({
  page,
}) => {
  const email = await guestShop(page);
  await page.goto("/keys");
  const RULE =
    "A guest shop can have 1 active key. It stops working when the shop closes.";
  await expect(main(page)).toContainText(RULE);
  const other = await page.context().newPage();
  await other.goto("/keys");
  await make(page);
  // The page comes up to date, with no room for another: the key stays.
  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(
    page.getByRole("button", { name: "Runs stopped. Resume" }),
  ).toBeVisible();
  await expect(active(page)).toContainText("Never used");
  await expect(shown(page)).toBeVisible();
  await button(page, "Done").click();
  await expect(main(page)).toContainText(
    `${RULE} Revoke yours to make another.`,
  );
  await expect(name(page)).toHaveCount(0);
  await inspect(page, "a guest with their one key");

  // This tab does not know yet.
  await name(other).fill("Another");
  await button(other, "Make a key").click();
  const said = main(other).getByRole("alert").filter({ hasText: "no room" });
  await expect(said).toBeFocused();
  await expect(said).toHaveText(
    "There is no room for another key. One was made since you opened this page. Reload it to see.",
  );
  await other.close();

  await button(page, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(revoked(page)).toHaveCount(1);
  await expect(name(page)).toBeVisible();
  // 20 in all, and nothing left to revoke would help.
  await addKeys(email, 19, "revoked");
  await page.reload();
  await expect(main(page)).toContainText(
    "A guest shop can make 20 keys in all, and this one has.",
  );
  await expect(name(page)).toHaveCount(0);
});

test("with ten active keys the reason stands in place of the form", async ({
  page,
}) => {
  const email = await newShop(page);
  await addKeys(email, 3, "revoked");
  await addKeys(email, 10, "active");
  await page.reload();
  await expect(main(page)).toContainText(
    "This shop has 10 active keys, the most it can have. Revoke one to make another.",
  );
  await expect(name(page)).toHaveCount(0);
  await expect(active(page)).toHaveCount(10);
  await expect(revoked(page)).toHaveCount(3);
  await expect(revoked(page).getByRole("button")).toHaveCount(0);
  await inspect(page, "ten active keys");
  await active(page).first().getByRole("button").click();
  await button(page, "Revoke it").click();
  await expect(active(page)).toHaveCount(9);
  await expect(name(page)).toBeVisible();
});

test("only an admin sees and makes keys, also when the role changed since", async ({
  page,
  browser,
}) => {
  const owner = await newShop(page);
  await make(page);
  await button(page, "Done").click();
  const other = await colleague(browser, owner, "approver");
  await other.goto("/keys");
  await expect(main(other)).toContainText(
    "Only an admin can see and make keys.",
  );
  await expect(main(other).getByRole("button")).toHaveCount(0);
  await expect(main(other).getByRole("textbox")).toHaveCount(0);
  const source = await (await other.request.get("/keys")).text();
  expect(source).not.toContain("shp_");
  expect(source).not.toContain("Till");
  await inspect(other, "keys for an approver");
  await other.context().close();

  // No longer an admin, with the screen still open.
  await setRole(owner, "approver");
  await name(page).fill("Another");
  await button(page, "Make a key").click();
  await expect(
    main(page)
      .getByRole("alert")
      .filter({ hasText: "Only an admin can see and make keys." }),
  ).toBeFocused();
  await button(page, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(active(page).getByRole("alert")).toHaveText(
    "Only an admin can revoke keys.",
  );
  await setRole(owner, "admin");
  await page.reload();
  await expect(active(page)).toHaveCount(1);
  await expect(revoked(page)).toHaveCount(0);
});

const OLD = "To make a key, sign in again. It has been more than a day.";

test("a sign-in from a day ago makes no key, and still revokes one", async ({
  page,
}) => {
  const email = await newShop(page);
  await make(page);
  await button(page, "Done").click();
  await signedInADayAgo(email);

  // Left open, the form says so at the press and keeps the name.
  await name(page).fill("Another");
  await button(page, "Make a key").click();
  const said = main(page).getByRole("alert").filter({ hasText: OLD });
  await expect(said).toBeFocused();
  await expect(name(page)).toHaveValue("Another");
  await expect(
    said.getByRole("link", { name: "Sign in again in a new tab" }),
  ).toHaveAttribute("target", "_blank");
  await expect(active(page)).toHaveCount(1);

  await page.reload();
  await expect(main(page)).toContainText(OLD);
  await expect(name(page)).toHaveCount(0);
  await inspect(page, "keys after a day");
  await button(page, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(revoked(page)).toHaveCount(1);

  await main(page).getByRole("link", { name: "Sign in again" }).click();
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fkeys&again=1$/);
  await askForLink(page, email);
  await followLink(page, await linkFor(email));
  await expect(page).toHaveURL(/\/keys$/);
  await make(page);
});

test("a reply that is lost says that a key may be there, and leads to it", async ({
  page,
}) => {
  await newShop(page);
  await loseReplies(page);
  await name(page).fill("Till");
  await button(page, "Make a key").click();
  const said = main(page).getByRole("alert").filter({ hasText: NO_KEY });
  await expect(said).toBeFocused();
  await expect(shown(page)).toHaveCount(0);
  await page.reload();
  await expect(active(page)).toHaveCount(1);
  await button(page, "Revoke “Till”").click();
  await button(page, "Revoke it").click();
  await expect(active(page).getByRole("alert")).toHaveText(
    "No reply came back, so this may or may not have gone through. Reload the page to see.",
  );
  await page.reload();
  await expect(revoked(page)).toHaveCount(1);
});

test("a key by keyboard alone, on a phone's width in the dark", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.setViewportSize({ width: 375, height: 700 });
  await page.emulateMedia({ colorScheme: "dark" });
  await newShop(page);
  const { keyboard } = page;
  const focused = (name: string) =>
    expect(page.locator(":focus")).toHaveAccessibleName(name);
  const tab = async (...names: string[]) => {
    for (const name of names) {
      await keyboard.press("Tab");
      await focused(name);
    }
  };
  await name(page).focus();
  await keyboard.type("Till");
  await tab("Make a key");
  await keyboard.press("Enter");
  await focused("Key “Till”");
  // Selected already, so it can be copied without the button too.
  const key = await shown(page).inputValue();
  await keyboard.press("ControlOrMeta+c");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied === key).toBe(true);
  // All of it can be read, also here.
  const cut = await shown(page).evaluate(
    (el) =>
      el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
  );
  expect(cut).toBe(false);
  await tab("Copy", "Done");
  await keyboard.press("Enter");
  await focused("This shop's keys");
  await tab("Revoke “Till”");
  await keyboard.press("Enter");
  await focused("Keep it");
  await expect(page.locator(":focus")).toHaveAccessibleDescription(
    "Systems that use “Till” stop at once.",
  );
  await keyboard.press("Enter");
  await focused("Revoke “Till”");
  await keyboard.press("Enter");
  await tab("Revoke it");
  await keyboard.press("Enter");
  await focused("This shop's keys");
  await expect(revoked(page)).toHaveCount(1);
});

test("before scripts run, a press sends nothing", async ({ browser }) => {
  const context = await browser.newContext({
    javaScriptEnabled: false,
    storageState: ACCOUNT,
  });
  const bare = await context.newPage();
  await bare.goto("/keys");
  await expect(button(bare, "Make a key")).toBeDisabled();
  await name(bare).fill("Till");
  await name(bare).press("Enter");
  // A sent form would have left by now.
  await bare.waitForTimeout(1_000);
  await expect(bare).toHaveURL("/keys");
  await context.close();
});
