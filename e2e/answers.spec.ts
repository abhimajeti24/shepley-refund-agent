import type { Page } from "@playwright/test";
import {
  actsTurns,
  askedUnder,
  changeAnswer,
  colleague,
  expect,
  inDoubt,
  nameWorkspace,
  playActs,
  saveLimits,
  savePolicy,
  saying,
  signInAsNewPerson,
  test,
  textOf,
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

const TRY_IT = "Run a sample case: this answer should close it by itself.";
const COVERED =
  "Started. A saved answer covers this one, so it should close by itself.";
/** Past cases are checked only once Undo has closed. */
const afterUndo = { timeout: 20_000 };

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
/** The list as it is now, in a tab that will not hear of later changes. */
async function openOldList(page: Page) {
  await page.goto("/answers");
  await expect(button(page, "Stop using")).toBeVisible();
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
  // Code asks this question, so its words are fixed.
  await expect(panel(page).getByRole("textbox")).toHaveCount(3);
  await expect(
    panel(page).getByRole("textbox", { name: "Question" }),
  ).toHaveCount(0);
  await expect(page.getByLabel("Refund", { exact: true })).toBeChecked();
  await expect(page.getByLabel("Replacement")).not.toBeChecked();
  await expect(page.getByLabel("Late by at least")).toHaveValue("1");
  await expect(page.getByLabel("Reported within")).toHaveValue("30");
  await expect(
    page.getByText("Matches 1 of your last 1 case.", { exact: true }),
  ).toBeVisible(afterUndo);
  await page.getByText("See them").click();
  // Looking at a case leaves the form where it is.
  const looked = page.waitForEvent("popup");
  await panel(page)
    .getByRole("link", { name: "Tent arrived torn (opens in a new tab)" })
    .click();
  await expect((await looked).getByRole("heading", { level: 1 })).toHaveText(
    "Tent arrived torn",
  );
  await expect(answerBox(page)).toHaveValue(YES);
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

test("once an answer has worked, a limit in the way holds nobody up", async ({
  page,
}) => {
  const owner = await withUse(page);
  await openAnswers(page);
  await button(page, "Stop using").click();
  await button(page, "Stop using it").click();
  await saveLimits(owner, { refund: { maxCents: 5_000, alwaysAsk: false } });
  // The samples take turns: the flagged message first, then the same question.
  for (const count of [1, 2]) {
    await page.goto("/asks");
    await button(page, "Run a sample case").click();
    await expect(asks(page)).toHaveCount(count, { timeout: 30_000 });
  }
  await asks(page).filter({ hasText: "Tom H." }).click();
  const heading = page.getByRole("heading", { level: 1 });
  await expect(heading).toHaveText(/^Refund \$54\.00/);
  const stopped = page.url();
  await button(page, "Approve refund of $54.00").click();
  await expect(heading).toHaveText(/^Refund \$84\.00/);
  // Whoever goes back to it can still read why there is no answer to save.
  await page.goto(stopped);
  await expect(
    main(page).getByText(
      "The policy's own question comes up once the limit is $54.00 or more.",
    ),
  ).toBeVisible();
});

for (const [way, maxCents] of [
  ["Go on", 5_000],
  ["Just this once", 10_000],
] as const)
  test(`"${way}" waits until the approval has come back`, async ({ page }) => {
    const owner = await signInAsNewPerson(page);
    await nameWorkspace(page);
    await saveLimits(owner, { refund: { maxCents, alwaysAsk: false } });
    await button(page, "Run a sample case").click();
    await asks(page).click({ timeout: 30_000 });
    await expect(page).toHaveURL(/\/asks\/[^/]+$/);
    // The decision is made, and its reply is still on the way.
    let reply = () => {};
    const held = new Promise<void>((resolve) => {
      reply = resolve;
    });
    await page.route("**/asks/**", async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch();
      await held;
      await route.fulfill({ response });
    });
    await button(page, "Approve refund of $95.00").click();
    // Opening the ask again shows what comes after, before the reply is there.
    await asks(page).click();
    await expect(button(page, way)).toHaveAttribute("aria-disabled", "true");
    reply();
    await expect(button(page, "Undo")).toBeVisible();
    await button(page, way).click({ timeout: 3_000 });
    await expect(main(page).getByText("Nothing needs you.")).toBeVisible();
  });

test("an answer is saved even when nobody can say what comes next", async ({
  page,
}) => {
  const owner = await withAsks(page);
  // No form saves this. The look at the next sample fails on it.
  await saveLimits(owner, { refund: null });
  await approve(page);
  await button(page, "Save answer").click();
  await expect(main(page).getByText(/^Saved\./)).toHaveText(
    "Saved. Shepley will use it from now on.",
  );
  await openAnswers(page);
  await expect(page.getByRole("heading", { name: YES })).toBeVisible();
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
  // The other ask was put before there was an answer, so it still waits. It
  // comes before one more sample.
  await expect(page.getByText("Run a sample case:")).toHaveCount(0);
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
  await expect(other).not.toContainText("new cases");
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

const onReview = "Shepley asks until someone looks at it.";
/** With the policy as the only reason: samples keep to the built-in one. */
const onNewPolicy =
  "For cases under the new policy, Shepley asks until someone looks at it.";
const CHANGED = "The policy changed. See what changed.";
const OTHER_DAYS =
  "This answer is about 30 days, and your policy now says 45. For cases under the new policy, Shepley will ask again.";

test("an answer says every reason it stopped, and where it still counts", async ({
  page,
}) => {
  const owner = await withUse(page);
  const usedOn = page.url();
  await savePolicy(owner, 2);
  await openAnswers(page);
  const why = main(page).getByText(/until someone looks at it\.$/);
  await expect(why).toHaveText(`${CHANGED} ${onNewPolicy}`);
  await main(page).getByRole("link", { name: "See cases" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(YES);
  await expect(why).toHaveText(`${CHANGED} ${onNewPolicy}`);
  const counts = main(page).getByText(/^It still counts/);
  await expect(counts).toHaveText(
    "It still counts for sample cases and for cases opened under a policy it was given or confirmed for.",
  );
  await expect(
    main(page).getByRole("link", { name: "See what changed" }),
  ).toHaveAttribute("href", "/policy#versions");
  await inspect(page, "an answer from before the policy changed");

  // Saved while the page was open: the same reason, for a policy it never showed.
  await savePolicy(owner, 3);
  await button(page, "Still right").click();
  await expect(
    page.getByText(
      "The policy changed since you opened this page. Look at this answer again before you confirm it.",
    ),
  ).toBeFocused();

  // One given under the shop's own policy never counted for the samples.
  await changeAnswer(owner, "policy_version = 2");
  await page.reload();
  await expect(counts).toHaveText(
    "It still counts for cases opened under a policy it was given or confirmed for.",
  );

  // A second reason that this page has not shown.
  // A day back: the database's clock may be ahead of the app's.
  await changeAnswer(owner, "review_on = now() - interval '1 day'");
  await button(page, "Still right").click();
  await expect(
    page.getByText(
      "This answer changed since you opened it. Look at it again before you confirm it.",
    ),
  ).toBeFocused();
  const two = `${CHANGED} Not looked at for 180 days. ${onReview}`;
  await expect(why).toHaveText(two);
  await expect(counts).toHaveCount(0);

  await page.goto(usedOn);
  await button(page, "This was wrong here").click();
  await expect(main(page).getByText(/^Stopped\./)).toBeVisible();
  await openAnswers(page);
  await expect(why).toHaveText(`Marked wrong on Tarp has a tear. ${two}`);
  await inspect(page, "an answer that stopped for three reasons");
  await button(page, "Still right").click();
  await expect(page.getByRole("heading", { name: "In use (1)" })).toBeVisible();
  await expect(why).toHaveCount(0);
});

test("an answer about a late parcel can only be stopped once the policy has other days", async ({
  page,
}) => {
  const owner = await withUse(page);
  await savePolicy(owner, 2, 45);
  const onlyStops = async () => {
    await expect(main(page).getByText(/^The policy changed\./)).toHaveText(
      `${CHANGED} ${OTHER_DAYS}`,
    );
    await expect(button(page, "Stop using")).toBeVisible();
    await expect(button(page, "Still right")).toHaveCount(0);
    await expect(main(page).getByRole("link", { name: "Edit" })).toHaveCount(0);
  };
  await openAnswers(page);
  await onlyStops();
  await main(page).getByRole("link", { name: "See cases" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(YES);
  await onlyStops();
  await inspect(page, "an answer about other days");
  // Asking for the form by its address gives none.
  await page.goto(`${new URL(page.url()).pathname}?edit=1`);
  await onlyStops();
  await expect(main(page).getByRole("textbox")).toHaveCount(0);
  await button(page, "Stop using").click();
  await button(page, "Stop using it").click();
  await expect(
    page.getByText("Stopped. Cases like these will be asked again."),
  ).toBeFocused();
});

test("an answer saved on a case from before the policy changed says where it counts", async ({
  page,
}) => {
  const owner = await withAsks(page, 3);
  await savePolicy(owner, 2);
  await approve(page);
  await button(page, "Save answer").click();
  const said = main(page).getByText(/^Saved\./);
  const SAMPLES =
    "Saved. It counts for sample cases and for cases opened under the same policy as this one.";
  await expect(said).toHaveText(
    `${SAMPLES} For new cases, someone has to confirm it on Answers.`,
  );
  await expect(button(page, "Undo")).toHaveCount(0, afterUndo);
  await inspect(page, "an answer that new cases do not use");

  // The next case came in under version 2. The newest has other days.
  await savePolicy(owner, 3, 45);
  await expect(page).toHaveURL(/\/asks\/[^/]+$/);
  await askedUnder(page.url().split("/").at(-1) as string, 2);
  await approve(page);
  await button(page, "Save answer").click();
  await expect(said).toHaveText(
    `Saved. It counts for cases opened under the same policy as this one. ${OTHER_DAYS}`,
  );

  // A sample keeps to the built-in policy, and so to these 30 days. No other
  // ask waits, so the next step is a sample.
  await approve(page);
  await expect(button(page, "Replace it")).toBeVisible(afterUndo);
  await button(page, "Replace it").click();
  await expect(said).toHaveText(
    `Saved. It counts for sample cases. ${OTHER_DAYS} ${TRY_IT}`,
  );
});

test("replacing the one answer that new cases use says so before the press", async ({
  page,
}) => {
  const owner = await withAsks(page, 2);
  await approve(page);
  await save(page);
  await savePolicy(owner, 2);
  // Someone confirmed it since, so it counts for the new version too.
  await changeAnswer(owner, "policy_version = 2, earlier_versions = '{1}'");
  await approve(page);
  const other = panel(page).getByRole("group", {
    name: "You already have an answer for some of these cases",
  });
  await expect(other).toContainText(
    "The old one also counted for new cases. If you replace it, Shepley will ask at those again.",
    afterUndo,
  );
  await inspect(page, "an answer to replace that new cases use");
  await button(page, "Replace it").click();
  await expect(main(page).getByText(/^Saved\./)).toContainText(
    "For new cases, someone has to confirm it on Answers.",
  );
  await main(page).getByRole("link", { name: "Answers", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "Needs review (1)" }),
  ).toBeVisible();
  await main(page).getByRole("link", { name: "See what changed" }).click();
  await expect(page).toHaveURL(/\/policy#versions$/);
  await expect(
    page.getByRole("heading", { name: "Earlier versions" }),
  ).toBeInViewport();
  // Beside the form it leaves the page, and what was typed on it, alone.
  await openAnswers(page);
  await main(page).getByRole("link", { name: "Edit" }).click();
  await expect(
    main(page).getByRole("link", {
      name: "See what changed (opens in a new tab)",
    }),
  ).toHaveAttribute("target", "_blank");
});

test("an answer beside one that new cases use does not ask to be confirmed", async ({
  page,
}) => {
  const owner = await withAsks(page, 2);
  await approve(page);
  await save(page);
  await savePolicy(owner, 2);
  // As one given under the new policy, so it stands in nobody's way here.
  await changeAnswer(owner, "policy_version = 2");
  await approve(page);
  await button(page, "Save answer").click();
  await expect(main(page).getByText(/^Saved\./)).toHaveText(
    `Saved. It counts for sample cases. For new cases, the other answer still counts. ${TRY_IT}`,
  );
});

test("in a shop with its own policy an answer closes the next sample, and says so", async ({
  page,
}) => {
  const owner = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await savePolicy(owner, 2);
  await button(page, "Run a sample case").click();
  await expect(asks(page)).toHaveCount(1, { timeout: 30_000 });
  await approve(page);
  await button(page, "Save answer").click();
  const said = main(page).getByText(/^Saved\./);
  const SAMPLES =
    "Saved. It counts for sample cases. For new cases, someone has to confirm it on Answers.";
  await expect(said).toHaveText(`${SAMPLES} ${TRY_IT}`);
  await expect(main(page).getByText("Nothing needs you.")).toBeVisible();
  await inspect(page, "what comes next in a shop with its own policy");
  await button(page, "Run a sample case").click();
  await expect(main(page).getByText(COVERED)).toBeVisible();
  await expect(said).toHaveText(SAMPLES);
  await main(page).getByRole("link", { name: "Open the case" }).click();
  await expect(rows(page).last()).toContainText("Refunded $54.00", {
    timeout: 40_000,
  });
});

const wasEdited =
  "Nothing was changed: this answer was edited since you opened it.";

test("stopping or marking an answer from an old page says nothing changed, and leads to the one in use", async ({
  page,
}) => {
  await withUse(page);
  const old = await page.context().newPage();
  await openOldList(old);
  const other = await page.context().newPage();
  await openOldList(other);
  await main(other).getByRole("link", { name: "Edit" }).click();
  await other.getByRole("textbox", { name: "Answer" }).fill("Refund it.");
  await button(other, "Save answer").click();
  await expect(other.getByRole("heading", { level: 1 })).toHaveText(
    "Refund it.",
  );

  await button(page, "This was wrong here").click();
  await expect(main(page).getByRole("alert")).toContainText(wasEdited);
  await expect(main(page).getByText(/^Stopped\./)).toHaveCount(0);

  await button(old, "Stop using").click();
  await button(old, "Stop using it").click();
  const said = main(old).getByText(wasEdited);
  await expect(said).toBeFocused();
  await expect(old.getByText(/^Stopped\./)).toHaveCount(0);
  await expect(old.getByRole("heading", { name: "In use (1)" })).toBeVisible();
  await said.getByRole("link", { name: "Open the newest version" }).click();
  await expect(old.getByRole("heading", { level: 1 })).toHaveText("Refund it.");
  await expect(button(old, "Stop using")).toBeVisible();
});

test("an edit is refused once the answer was marked wrong, and keeps its words", async ({
  page,
}) => {
  await withUse(page);
  const form = await page.context().newPage();
  await openOldList(form);
  await main(form).getByRole("link", { name: "Edit" }).click();
  const words = form.getByRole("textbox", { name: "Answer" });
  await words.fill("Refund it.");
  await button(page, "This was wrong here").click();
  await expect(main(page).getByText(/^Stopped\./)).toBeVisible();

  await button(form, "Save answer").click();
  await expect(main(form).getByRole("alert")).toHaveText(
    "This answer was just marked wrong. Look at it again before you save your edit.",
  );
  await expect(main(form).getByText(/^Marked wrong on/)).toContainText(
    "Tarp has a tear",
  );
  await expect(words).toHaveValue("Refund it.");
  // Now the mark has been seen.
  await button(form, "Save answer").click();
  await expect(form.getByRole("heading", { level: 1 })).toHaveText(
    "Refund it.",
  );
});

test("replacing an answer someone else has stopped clears it away and keeps the draft", async ({
  page,
}) => {
  await withAsks(page, 2);
  await approve(page);
  await save(page);
  await approve(page);
  await expect(button(page, "Replace it")).toBeVisible(afterUndo);
  await answerBox(page).fill("Refund it.");
  const other = await page.context().newPage();
  await openOldList(other);
  await button(other, "Stop using").click();
  await button(other, "Stop using it").click();
  await expect(other.getByText(/^Stopped\./)).toBeVisible();

  await button(page, "Replace it").click();
  await expect(panel(page).getByRole("alert")).toHaveText(
    "The other answer is no longer in the way. Save again.",
  );
  await expect(button(page, "Replace it")).toHaveCount(0);
  await expect(button(page, "Save answer")).toBeFocused();
  await expect(answerBox(page)).toHaveValue("Refund it.");
  await save(page);
});

test("marking an answer wrong says nothing false about a refund in doubt", async ({
  page,
}) => {
  await withUse(page);
  await inDoubt(page.url().split("/").at(-1) as string);
  await page.reload();
  await button(page, "This was wrong here").click();
  await expect(main(page).getByText(/^Stopped\./)).toHaveText(
    "Stopped. The refund on this case may or may not have gone through. This does not change it.",
  );
});

test("past cases are checked only once Undo has closed", async ({ page }) => {
  await withAsks(page);
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) sent++;
  });
  await approve(page);
  await expect(
    page.getByText("Your past cases are checked once Undo closes."),
  ).toBeVisible();
  // Far past the 400 ms, with Undo still open.
  await page.waitForTimeout(2_500);
  await expect(button(page, "Undo")).toBeVisible();
  expect(sent, "only the approval").toBe(1);
  await expect(page.getByText("Matches 1 of your last 1 case.")).toBeVisible(
    afterUndo,
  );
  expect(sent, "and one check").toBe(2);
});

test("a save whose reply was lost says it cannot tell", async ({ page }) => {
  await withAsks(page);
  await approve(page);
  await save(page);
  await openAnswers(page);
  await main(page).getByRole("link", { name: "Edit" }).click();
  await expect(page.getByText(/^Matches/)).toBeVisible();
  await page.getByRole("textbox", { name: "Answer" }).fill("Refund it.");
  await page.route("**/answers/**", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await button(page, "Save answer").click();
  const said = main(page).getByRole("alert");
  await expect(said).toContainText(
    "No reply came back, so this may or may not be saved.",
  );
  await expect(page.getByRole("textbox", { name: "Answer" })).toHaveValue(
    "Refund it.",
  );
  const looked = page.waitForEvent("popup");
  await said.getByRole("link", { name: "Answers" }).click();
  await expect(
    (await looked).getByRole("heading", { name: "Refund it." }),
  ).toBeVisible();
});

/** A shop where the crew left something the policy never mentions to a person. */
async function withSilence(page: Page, what: string) {
  const turns = await actsTurns();
  const form = { ...JSON.parse(textOf(turns[0])), intent: "other" };
  const reply = {
    action: "reply_only",
    orderNumber: null,
    lines: [],
    amountCents: null,
    clauses: [],
    reply: "Sorry, we don't wrap gifts.",
  };
  const asksDraft = {
    ...turns[5],
    content: [
      {
        type: "tool_use",
        id: "toolu_silent",
        name: "draft",
        input: {
          goal: "Say no to gift wrapping.",
          open: { kind: "policy_silent", what },
          answers: [],
        },
      },
    ],
  };
  await playActs(page, [
    saying(turns[0], JSON.stringify(form)),
    ...turns.slice(1, 5),
    asksDraft,
    saying(turns[6], JSON.stringify(reply)),
    turns[7],
  ]);
}

test("the next step is named for the answer just saved, not for an older one", async ({
  page,
}) => {
  await withSilence(page, "Sam K. asks to have order 11201 wrapped as a gift.");
  await page.goto("/asks");
  await button(page, "Run a sample case").click();
  await expect(asks(page)).toHaveCount(2, { timeout: 30_000 });
  await asks(page).filter({ hasText: "$95.00" }).click();
  await approve(page);
  await save(page);
  await button(page, "Approve reply").click();
  await expect(panel(page)).toBeVisible();
  await answerBox(page).fill("We don't wrap gifts.");
  await button(page, "Save answer").click();
  await expect(main(page).getByText("Nothing needs you.")).toBeVisible();
  await expect(main(page).getByText(/^Saved\./)).toHaveText(
    "Saved. Shepley will use it from now on.",
  );
  // The older one does close it.
  await button(page, "Run a sample case").click();
  await expect(main(page).getByText(COVERED)).toBeVisible();
});

test("a person words the question of an answer about what the policy never mentions", async ({
  page,
}) => {
  const what = "Sam K. asks to have order 11201 wrapped as a gift.";
  await withSilence(page, what);
  await page.goto("/asks");
  await button(page, "Approve reply").click();
  await expect(panel(page).getByRole("heading")).toBeFocused();
  const question = page.getByRole("textbox", { name: "Question" });
  await expect(question).toHaveValue(what);
  await expect(question).toHaveAccessibleDescription(
    "Shepley compares new cases with these words. Leave out names and order numbers.",
  );
  await expect(question).toHaveAttribute("maxlength", "300");
  await page.keyboard.press("Tab");
  await expect(question).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(answerBox(page)).toBeFocused();
  await expect(page.getByText(/^Matches/)).toBeVisible(afterUndo);
  await inspect(page, "a question to word");

  // The first thing that is missing takes focus.
  await question.fill(" ");
  await button(page, "Save answer").click();
  await expect(question).toBeFocused();
  await expect(question).toHaveAttribute("aria-invalid", "true");
  await expect(question).toHaveAccessibleDescription(
    "Write the question first.",
  );
  await inspect(page, "a question left empty");
  await question.fill("Do we wrap gifts?");
  await button(page, "Save answer").click();
  await expect(answerBox(page)).toBeFocused();
  await answerBox(page).fill("We don't wrap gifts.");
  await save(page);

  await openAnswers(page);
  await main(page).getByRole("link", { name: "Edit" }).click();
  await expect(question).toHaveValue("Do we wrap gifts?");
  await question.fill("Do we wrap gifts or add a card?");
  await button(page, "Save answer").click();
  await expect(
    page.getByText("Saved. Shepley will use it from now on."),
  ).toBeFocused();
  await expect(
    main(page).getByText("Do we wrap gifts or add a card?"),
  ).toBeVisible();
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
  await expect(button(page, "Replace it")).toBeVisible(afterUndo);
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
  await expect(page.getByText(/^Matches 2 of your last 2/)).toBeVisible(
    afterUndo,
  );
  await page.getByText("See them").click();
  await inspect(page, "the save panel");
  await save(page);
  await approve(page);
  await expect(button(page, "Replace it")).toBeVisible(afterUndo);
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
