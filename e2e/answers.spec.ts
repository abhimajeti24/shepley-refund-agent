import type { Page } from "@playwright/test";
import {
  colleague,
  expect,
  nameWorkspace,
  signInAsNewPerson,
  test,
  withAsks,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test makes its own shop and plays sample cases through it.
test.describe.configure({ timeout: 150_000 });

const YES = "Count the 30 days from delivery, not from the order.";
const NO = "Keep to 30 days from the order, even when the parcel came late.";
const MARKUP = `<b>Count</b> from <img src="x" onerror="alert(1)"> delivery`;

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) =>
  main(page).getByRole("button", { name, exact: true });
const asks = (page: Page) =>
  page.getByRole("navigation", { name: "Asks" }).getByRole("link");
const panel = (page: Page) =>
  page.getByRole("form", { name: "Use this answer next time?" });
const answerBox = (page: Page) =>
  panel(page).getByRole("textbox", { name: "Answer" });
const rows = (page: Page) =>
  page.getByRole("list", { name: "What happened" }).getByRole("listitem");

/** Approves the ask in front, and waits for the panel. */
async function approve(page: Page) {
  await button(page, "Approve refund of $95.00").click();
  await expect(panel(page)).toBeVisible();
}
async function save(page: Page) {
  await button(page, "Save answer").click();
  await expect(
    page.getByText("Saved. Shepley will use it from now on."),
  ).toBeVisible();
}
/** Runs the next sample case and opens it from the note. */
async function runNext(page: Page) {
  await page.goto("/asks");
  await button(page, "Run a sample case").click();
  await main(page).getByRole("link", { name: "Open the case" }).click();
  await expect(page).toHaveURL(/\/cases\//);
}
async function openAnswers(page: Page) {
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Answers" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Answers");
}
/** A shop whose saved answer has closed a case. That case is open. */
async function withUse(page: Page) {
  const owner = await withAsks(page);
  await approve(page);
  await save(page);
  await runNext(page);
  await expect(rows(page).last()).toContainText("Refunded $54.00", {
    timeout: 40_000,
  });
  return owner;
}

test("answer, save, and the next case closes by itself and shows the answer", async ({
  page,
}) => {
  await withAsks(page);
  await approve(page);
  await expect(page.getByText(/^Approved\./)).toBeVisible();
  await expect(button(page, "Undo")).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Use this answer next time?" }),
  ).toBeFocused();
  await expect(answerBox(page)).toHaveValue(YES);
  await expect(page.getByLabel("Refund", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Replacement")).not.toBeChecked();
  await expect(page.getByLabel("Late by at least")).toHaveValue("1");
  await expect(page.getByLabel("Reported within")).toHaveValue("30");
  await expect(
    page.getByText("Matches 1 of your last 1 case.", { exact: true }),
  ).toBeVisible();
  await page.getByText("See them").click();
  await expect(
    panel(page).getByRole("link", { name: "Tent arrived torn" }),
  ).toBeVisible();
  // Conditions its own case does not meet match nothing.
  await page.getByLabel("Late by at least").fill("20");
  await expect(page.getByText("Matches 0 of your last 1 case.")).toBeVisible();
  await button(page, "Save answer").click();
  await expect(
    page.getByText("The case this came from does not meet these conditions."),
  ).toBeVisible();
  await page.getByLabel("Late by at least").fill("1");
  await save(page);
  await expect(page.getByText("Nothing needs you.")).toBeVisible();

  await runNext(page);
  await expect(rows(page).last()).toContainText("Refunded $54.00", {
    timeout: 40_000,
  });
  await expect(rows(page).filter({ hasText: /^Asked:/ })).toHaveCount(0);
  // The answer stands right before what it let through.
  const used = rows(page).nth(-2);
  await expect(used).toContainText("Used a saved answer");
  await expect(used).toContainText(YES);
  await used.getByRole("link", { name: /^You saved this on \d/ }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(YES);
  await expect(
    main(page).getByText(
      "when the parcel was at least 1 day late and it was reported within 30 days of delivery",
    ),
  ).toBeVisible();
  await expect(
    main(page).getByRole("link", { name: "Tarp has a tear" }),
  ).toBeVisible();
});

test("just this once saves nothing", async ({ page }) => {
  await withAsks(page);
  await approve(page);
  await button(page, "Just this once").click();
  await expect(page.getByText("Nothing needs you.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Asks" })).toBeFocused();
  await openAnswers(page);
  await expect(
    page.getByText(
      "No answers yet. After you approve a judgement question, you can save your answer here.",
    ),
  ).toBeVisible();
});

test("the panel keeps what was typed while the desk refreshes", async ({
  page,
}) => {
  await withAsks(page);
  await approve(page);
  await answerBox(page).fill("Count from the day it came.");
  await page.getByLabel("Replacement").check();
  await page.getByLabel("Reported within").fill("20");
  await page.waitForTimeout(7_000);
  await expect(answerBox(page)).toHaveValue("Count from the day it came.");
  await expect(page.getByLabel("Replacement")).toBeChecked();
  await expect(page.getByLabel("Reported within")).toHaveValue("20");
  await expect(page.getByLabel("Reported within")).toBeFocused();
});

test("saving the opposite shows the first answer and can replace it", async ({
  page,
}) => {
  await withAsks(page, 2);
  await approve(page);
  await save(page);
  // The other ask was put before there was an answer, so it still waits.
  await button(page, "Change").click();
  await page.getByLabel("Action").selectOption("reply_only");
  await button(page, "Approve reply").click();
  await expect(answerBox(page)).toHaveValue(NO);
  await expect(page.getByLabel("Action")).toHaveCount(0);
  await expect(
    main(page).getByText("Reply without changing anything"),
  ).toBeVisible();
  await expect(panel(page).getByText("Reply only")).toBeVisible();
  await button(page, "Save answer").click();
  const other = panel(page).getByRole("group", {
    name: "You already have an answer for some of these cases",
  });
  await expect(other).toBeFocused();
  await expect(other).toContainText(YES);
  await expect(button(page, "These are different questions")).toHaveCount(0);
  await button(page, "Replace it").click();
  await expect(
    page.getByText("Saved. Shepley will use it from now on."),
  ).toBeVisible();
  await openAnswers(page);
  await expect(page.getByRole("heading", { name: NO })).toBeVisible();
  await expect(page.getByText(YES)).toBeHidden();
  await page.getByText("Retired (1)").click();
  await expect(page.getByText(YES)).toBeVisible();
});

test("this was wrong here: the next case asks again", async ({ page }) => {
  await withUse(page);
  await button(page, "This was wrong here").click();
  const said = main(page).getByText(
    "Stopped. The refund on this case is not taken back.",
  );
  await expect(said).toBeVisible();
  await expect(said).toBeFocused();
  await expect(button(page, "This was wrong here")).toHaveCount(0);

  // The samples take turns: the flagged message first, then the same question.
  for (const count of [1, 2]) {
    await runNext(page);
    await expect(page.getByText("Waiting on a person.")).toBeVisible({
      timeout: 40_000,
    });
    await page.goto("/asks");
    await expect(asks(page)).toHaveCount(count);
  }
  await expect(asks(page).last()).toHaveAccessibleName(/^Refund \$54\.00/);
});

test("a wrong mark waits under needs review, and can be taken back or edited", async ({
  page,
}) => {
  await withUse(page);
  await button(page, "This was wrong here").click();
  await main(page).getByRole("link", { name: "See every case" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(YES);
  await openAnswers(page);
  await expect(
    page.getByRole("heading", { name: "Needs review (1)" }),
  ).toBeVisible();
  await expect(main(page).getByText(/^Marked wrong on/)).toContainText(
    "Tarp has a tear",
  );
  await button(page, "Still right").click();
  const said = page.getByText(
    "Kept. Shepley will use it for another 180 days.",
  );
  await expect(said).toBeFocused();
  await expect(page.getByRole("heading", { name: /Needs review/ })).toHaveCount(
    0,
  );

  await main(page).getByRole("link", { name: "Edit" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit this answer" }),
  ).toBeFocused();
  await page.getByRole("textbox", { name: "Answer" }).fill("Refund it.");
  await button(page, "Save answer").click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Refund it.",
  );
  await expect(
    page.getByText("Saved. Shepley will use it from now on."),
  ).toBeFocused();
  // The case keeps the words it used, and leads to the ones in use now.
  await page.goto("/cases");
  await page.getByRole("link", { name: /Tom H\./ }).click();
  const used = rows(page).filter({ hasText: "Used a saved answer" });
  await expect(used).toContainText(YES);
  await expect(button(page, "This was wrong here")).toHaveCount(0);
  await used.getByRole("link", { name: "Open the newest version" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Refund it.",
  );
});

test("stop using lists the cases first", async ({ page }) => {
  await withUse(page);
  await openAnswers(page);
  await expect(main(page).getByText("used in 1 case")).toBeVisible();
  await button(page, "Stop using").click();
  const asked = main(page).getByRole("group", { name: "Stop using this?" });
  await expect(asked).toBeFocused();
  await expect(
    asked.getByRole("link", { name: "Tarp has a tear" }),
  ).toBeVisible();
  await button(page, "Keep it").click();
  await expect(button(page, "Stop using")).toBeFocused();
  await button(page, "Stop using").click();
  await button(page, "Stop using it").click();
  await expect(
    page.getByText("Stopped. Cases like these will be asked again."),
  ).toBeFocused();
  await expect(page.getByRole("heading", { name: YES })).toBeHidden();
  await page.getByText("Retired (1)").click();
  await expect(page.getByRole("heading", { name: YES })).toBeVisible();
  await expect(button(page, "Stop using")).toHaveCount(0);
});

test("a ruling with markup shows as text on the ask, the answer and the case", async ({
  page,
}) => {
  await withAsks(page, 2);
  await approve(page);
  await answerBox(page).fill(MARKUP);
  await save(page);
  const shownAsText = async () => {
    await expect(main(page).getByText(MARKUP).first()).toBeVisible();
    await expect(page.locator("main b, main img")).toHaveCount(0);
  };
  await approve(page);
  await expect(button(page, "Replace it")).toBeVisible();
  await shownAsText();
  await button(page, "Just this once").click();
  await openAnswers(page);
  await shownAsText();
  await main(page).getByRole("link", { name: "See cases" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(MARKUP);
  await shownAsText();
  await runNext(page);
  await expect(
    rows(page).filter({ hasText: "Used a saved answer" }),
  ).toBeVisible({ timeout: 40_000 });
  await shownAsText();
});

test("a viewer sees answers and no buttons", async ({ page, browser }) => {
  const owner = await withUse(page);
  const path = new URL(page.url()).pathname;
  const viewer = await colleague(browser, owner, "viewer");
  await viewer.goto(path);
  await expect(
    rows(viewer).filter({ hasText: "Used a saved answer" }),
  ).toContainText(YES);
  await expect(main(viewer).getByRole("button")).toHaveCount(0);
  await openAnswers(viewer);
  await expect(viewer.getByRole("heading", { name: YES })).toBeVisible();
  await expect(main(viewer).getByRole("button")).toHaveCount(0);
  await expect(main(viewer).getByRole("link", { name: "Edit" })).toHaveCount(0);
  await main(viewer).getByRole("link", { name: "See cases" }).click();
  await expect(viewer.getByRole("heading", { level: 1 })).toHaveText(YES);
  await expect(main(viewer).getByRole("button")).toHaveCount(0);
  // Asking for the form by its address gives a viewer none.
  await viewer.goto(`${new URL(viewer.url()).pathname}?edit=1`);
  await expect(viewer.getByRole("heading", { level: 1 })).toHaveText(YES);
  await expect(main(viewer).getByRole("textbox")).toHaveCount(0);
  await viewer.context().close();
});

test("save by keyboard alone", async ({ page }) => {
  await withAsks(page);
  await page.keyboard.press("j");
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Refund $95.00 on order 11201?" }),
  ).toBeFocused();
  await page.keyboard.press("Control+Enter");
  await expect(
    page.getByRole("heading", { name: "Use this answer next time?" }),
  ).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(answerBox(page)).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(page.getByLabel("Replacement")).toBeFocused();
  await page.keyboard.press("Space");
  await expect(page.getByLabel("Replacement")).toBeChecked();
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    if (
      await button(page, "Save answer").evaluate(
        (el) => el === document.activeElement,
      )
    )
      break;
  }
  await expect(button(page, "Save answer")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Saved. Shepley will use it from now on."),
  ).toBeVisible();
  await expect(page.getByRole("heading", { name: "Asks" })).toBeFocused();
  await openAnswers(page);
  await expect(
    main(page).getByText(/^Refund or replacement · when/),
  ).toBeVisible();
});

test("no axe violations: panel, overlap, list, one answer, empty", async ({
  page,
}) => {
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await openAnswers(page);
  await expect(page.getByText("No answers yet.")).toBeVisible();
  await inspect(page, "no answers");

  await page.goto("/asks");
  for (const count of [1, 2]) {
    await button(page, "Run a sample case").click();
    await expect(asks(page)).toHaveCount(count, { timeout: 30_000 });
  }
  await approve(page);
  await expect(page.getByText(/^Matches 2 of your last 2/)).toBeVisible();
  await page.getByText("See them").click();
  await inspect(page, "the save panel");
  await save(page);
  await approve(page);
  await expect(button(page, "Replace it")).toBeVisible();
  await inspect(page, "an overlap");
  await button(page, "Just this once").click();

  await openAnswers(page);
  await inspect(page, "the answers");
  await button(page, "Stop using").click();
  await inspect(page, "stop using");
  await button(page, "Keep it").click();
  await main(page).getByRole("link", { name: "See cases" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(YES);
  await inspect(page, "one answer");
  await main(page).getByRole("link", { name: "Edit" }).click();
  await expect(
    page.getByRole("heading", { name: "Edit this answer" }),
  ).toBeVisible();
  await inspect(page, "editing it");
});
