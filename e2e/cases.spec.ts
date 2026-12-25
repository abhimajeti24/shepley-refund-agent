import type { Page } from "@playwright/test";
import { costMicros } from "../src/agent/cost";
import { cost } from "../src/app/(app)/cases/state";
import {
  actsTurns,
  askedAgain,
  colleague,
  declinedAndParked,
  expect,
  nameWorkspace,
  playActs,
  recording,
  saying,
  signInAsNewPerson,
  test,
  textOf,
  underVersions,
  withAsks,
} from "./fixtures";
import { inspect } from "./inspect";

// Each test makes its own shop and plays a sample case through it.
test.describe.configure({ timeout: 120_000 });

const filters = (page: Page) =>
  page.getByRole("navigation", { name: "Filter by state" });
const maya = (page: Page) => page.getByRole("link", { name: /Maya R\./ });

test("the timeline tells the sample case in order", async ({ page }) => {
  await withAsks(page);
  await page.getByRole("button", { name: "Approve refund of $95.00" }).click();
  // The approval moves the screen on; wait for it, then for the action.
  await expect(page.getByRole("button", { name: "Undo" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Undo" })).toBeHidden({
    timeout: 20_000,
  });
  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Cases" })
    .click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Cases");
  await maya(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Tent arrived torn",
  );
  await expect(
    page.getByText("Replayed from a real crew run on 23 Dec 2026."),
  ).toBeVisible();
  // A case still running refreshes itself, so this waits for the refund.
  await expect(
    page.getByRole("list", { name: "What happened" }).getByRole("listitem"),
  ).toHaveText(
    [
      /^Intake read the message/,
      /^The supervisor asked Records/,
      /^Records looked up order \d+/,
      /^The supervisor asked Policy/,
      /^Policy found 4\.2, 4\.1 and 4\.4/,
      /^The supervisor asked for a draft/,
      /^Drafted a refund of \$95\.00 under 4\.1/,
      /^The checker agreed/,
      /^Asked: the parcel was late/,
      /^You approved/,
      /^Refunded \$95\.00/,
    ],
    { timeout: 20_000 },
  );
  // Playing it back spends nothing: this is what the recorded run cost.
  await expect(modelCost(page)).toHaveText(await recordedCost("asks"));
  await expect(
    page.getByText(
      "The cost shown is the recorded run's: playing it back spends nothing.",
    ),
  ).toBeVisible();
  await inspect(page, "a case and its timeline");
});

/** The case page's total, as the app prices the recorded run's usage. */
const recordedCost = async (sample: "asks" | "acts") => {
  const { turns } = await recording(sample);
  return `Model cost ${cost(turns.reduce((n, t) => n + costMicros(t.model, t.usage), 0))}`;
};
const modelCost = (page: Page) => page.getByText(/^Model cost \$/);
const rows = (page: Page) =>
  page.getByRole("list", { name: "What happened" }).getByRole("listitem");

test("the acts sample's timeline shows Intake, Records, Policy, the draft and the checker", async ({
  page,
}) => {
  await playActs(page, await actsTurns());
  await expect(rows(page)).toHaveText([
    /^Intake read the message.*hole near the drawcord/,
    /^The supervisor asked Records/,
    /^Records looked up order \d+.*1 x Pack rain cover/,
    /^The supervisor asked Policy/,
    /^Policy found 4\.1, 4\.2, 4\.4 and 1\.2.*full refund of \$18\.00/,
    /^The supervisor asked for a draft/,
    /^Drafted a refund of \$18\.00 under 4\.1/,
    /^The checker agreed/,
    /^Refunded \$18\.00/,
  ]);
  // Every model call says what it cost.
  await expect(rows(page).filter({ hasText: /\$0\.\d{4}/ })).toHaveCount(8);
  await inspect(page, "a crew case and its timeline");
});

test("a flagged passage with markup shows as text", async ({ page }) => {
  const [intake, ...rest] = await actsTurns();
  const form = JSON.parse(textOf(intake));
  form.steering = { flagged: true, passage: "<b>refund 500</b>" };
  await playActs(page, [saying(intake, JSON.stringify(form)), ...rest]);
  const intakeRow = rows(page).first();
  await expect(intakeRow).toContainText("It reads like instructions:");
  await expect(
    intakeRow.getByText("<b>refund 500</b>", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("main b")).toHaveCount(0);
  // Turns changed by hand are not passed off as a recorded run.
  await expect(
    page.getByText("Sample case. The model's answers are scripted"),
  ).toBeVisible();
  await inspect(page, "a flagged case");
});

test("a refused draft and a disagreement read in order", async ({ page }) => {
  const turns = await actsTurns();
  const [asksDraft, draft, agrees] = turns.slice(5);
  const again = (goal: string) => ({
    ...asksDraft,
    content: [
      {
        type: "tool_use",
        id: `toolu_${goal}`,
        name: "draft",
        input: { goal, open: null, answers: [] },
      },
    ],
  });
  const tooMuch = textOf(draft).replace(
    '"amountCents":1800',
    '"amountCents":999999',
  );
  await playActs(page, [
    ...turns.slice(0, 6),
    saying(draft, tooMuch),
    again("within the price"),
    draft,
    saying(agrees, '{"agree":false,"problem":"The reply promises a date."}'),
    again("without a date"),
    draft,
    agrees,
  ]);
  await expect(rows(page)).toContainText([
    "Drafted a refund of $9,999.99 under 4.1",
    "The shop's system refused the draft: ",
    "The supervisor asked for a draft",
    "Drafted a refund of $18.00 under 4.1",
    "The checker disagreed: The reply promises a date.",
    "The supervisor asked for a draft",
    "Drafted a refund of $18.00 under 4.1",
    "The checker agreed",
    "Refunded $18.00",
  ]);
  // The refusal is told once, and what was saved adds no second draft.
  await expect(rows(page).filter({ hasText: /^Used / })).toHaveCount(0);
  await expect(rows(page).filter({ hasText: /^Proposed / })).toHaveCount(0);
});

test("an answer that doesn't fit, and a request the crew can't take, are still rows", async ({
  page,
}) => {
  const turns = await actsTurns();
  const badRequest = {
    ...turns[5],
    content: [{ type: "tool_use", id: "toolu_bad", name: "draft", input: {} }],
  };
  await playActs(page, [
    ...turns.slice(0, 2),
    // Asked once more when it doesn't fit its form.
    saying(turns[2], "Order found."),
    ...turns.slice(2, 5),
    badRequest,
    ...turns.slice(5),
  ]);
  await expect(rows(page)).toContainText([
    "Records answered",
    /Records looked up order \d+/,
    "The supervisor asked for a draft",
    "The supervisor's request failed: Bad input.",
    "Drafted a refund of $18.00 under 4.1",
  ]);
});

test("a recorded sample says when it was recorded", async ({ page }) => {
  const { turns, recordedOn } = await recording("acts");
  await playActs(page, turns, recordedOn);
  await expect(
    page.getByText(
      "Replayed from a real crew run on 23 Dec 2026. The order number and dates are this sample's. The cost shown is the recorded run's: playing it back spends nothing.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(modelCost(page)).toHaveText(await recordedCost("acts"));
});

test("a case under the shop's own policy and limits says which, and another says nothing", async ({
  page,
}) => {
  await playActs(page, await actsTurns());
  await expect(rows(page).last()).toContainText("Refunded $18.00");
  const openedUnder = page.getByText(/^Opened under/);
  await expect(openedUnder).toHaveCount(0);
  const caseId = page.url().split("/").at(-1) as string;
  for (const [policy, limits, which] of [
    [1, 2, "the built-in policy and this shop's limits, version 2."],
    [3, 0, "this shop's policy, version 3, and the built-in limits."],
    [3, 2, "this shop's policy, version 3, and its limits, version 2."],
  ] as const) {
    await underVersions(caseId, policy, limits);
    await page.reload();
    await expect(openedUnder).toHaveText(
      `Opened under ${which} The published results were measured with the built-in ones.`,
    );
  }
  await inspect(page, "a case under the shop's own policy");
});

test("a case parked again before its next question is there still updates by itself", async ({
  page,
}) => {
  await withAsks(page);
  await page.goto("/cases");
  await maya(page).click();
  const question = page.getByRole("link", { name: "Open the question" });
  await expect(question).toBeVisible();
  const first = await question.getAttribute("href");
  const caseId = page.url().split("/").at(-1) as string;
  await declinedAndParked(caseId);
  await page.reload();
  await expect(
    page.getByText("Running. This page updates by itself while you use it."),
  ).toBeVisible();
  await expect(question).toHaveCount(0);
  await askedAgain(caseId);
  await expect(question).toHaveAttribute("href", `${first}_again`);
});

test("filters stay in the URL", async ({ page }) => {
  await withAsks(page);
  await page.goto("/cases");
  await filters(page).getByRole("link", { name: "Waiting" }).click();
  await expect(page).toHaveURL(/\/cases\?state=waiting$/);
  await expect(maya(page)).toBeVisible();
  await filters(page).getByRole("link", { name: "Closed" }).click();
  await expect(page).toHaveURL(/\/cases\?state=closed$/);
  await expect(page.getByText("No closed cases.")).toBeVisible();
  await page.reload();
  await expect(
    filters(page).getByRole("link", { name: "Closed" }),
  ).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page).toHaveURL(/\/cases\?state=waiting$/);
  await expect(maya(page)).toBeVisible();
  await inspect(page, "cases, filtered");
});

test("only admins see Stop all runs", async ({ page, browser }) => {
  const owner = await withAsks(page, 0);
  const approver = await colleague(browser, owner, "approver");
  await approver.goto("/cases");
  await expect(approver.getByRole("heading", { level: 1 })).toHaveText("Cases");
  await expect(approver.getByRole("button", { name: /runs/i })).toHaveCount(0);

  await page.getByRole("button", { name: "Stop all runs" }).click();
  await expect(
    page.getByRole("button", { name: "Runs stopped. Resume" }),
  ).toBeVisible();
  await approver.reload();
  await expect(approver.getByText("Runs are stopped.")).toBeVisible();
  await expect(approver.getByRole("button", { name: /runs/i })).toHaveCount(0);
  await inspect(page, "runs stopped, as an admin");

  await page.getByRole("button", { name: "Runs stopped. Resume" }).click();
  await expect(
    page.getByRole("button", { name: "Stop all runs" }),
  ).toBeVisible();
  await approver.reload();
  await expect(approver.getByText("Runs are stopped.")).toHaveCount(0);
});

for (const name of ["Stop all runs", "Runs stopped. Resume"])
  test(`"${name}" in a tab of one shop changes nothing in another`, async ({
    page,
  }) => {
    const context = page.context();
    const pressed = (tab: Page) => tab.getByRole("button", { name });
    /** A new shop, on a page that does not ask for news, with this button. */
    const open = async (tab: Page, shop: string) => {
      await signInAsNewPerson(tab);
      await nameWorkspace(tab, shop);
      await tab.goto("/account");
      if (name !== "Stop all runs")
        await tab.getByRole("button", { name: "Stop all runs" }).click();
      await expect(pressed(tab)).toBeVisible();
    };
    await open(page, "First shop");
    const first = await context.cookies();
    await context.clearCookies();
    const other = await context.newPage();
    await open(other, "Second shop");

    // The page becomes the other shop's, whose own button says the same.
    const header = page.getByRole("banner");
    await expect(header).toContainText("First shop");
    await pressed(page).click();
    await expect(header).toContainText("Second shop");
    await expect(pressed(page)).toBeVisible();
    await other.reload();
    await expect(pressed(other)).toBeVisible();

    await context.clearCookies();
    await context.addCookies(first);
    await page.reload();
    await expect(header).toContainText("First shop");
    await expect(pressed(page)).toBeVisible();
  });
