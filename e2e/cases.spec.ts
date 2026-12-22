import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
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

// Each test makes its own shop and plays a sample case through it.
test.describe.configure({ timeout: 120_000 });

const filters = (page: Page) =>
  page.getByRole("navigation", { name: "Filter by state" });
const priya = (page: Page) => page.getByRole("link", { name: /Priya N\./ });

test("the timeline tells the sample case in order", async ({ page }) => {
  await withAsks(page);
  await page.getByRole("button", { name: "Approve refund of $84.00" }).click();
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
  await priya(page).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Tent arrived torn",
  );
  await expect(
    page.getByText("Sample case. The model's answers are scripted"),
  ).toBeVisible();
  // A case still running refreshes itself, so this waits for the refund.
  await expect(
    page.getByRole("list", { name: "What happened" }).getByRole("listitem"),
  ).toHaveText(
    [
      /^Intake read the message/,
      /^The supervisor asked Records/,
      /^Records looked up the customer's orders/,
      /^The supervisor asked Records/,
      /^Records looked up order \d+/,
      /^The supervisor asked Policy/,
      /^Policy found 4\.1 and 4\.2/,
      /^The supervisor asked for a draft/,
      /^Drafted a refund of \$84\.00 under 4\.1/,
      /^The checker agreed/,
      /^Asked: the parcel was late/,
      /^You approved/,
      /^Refunded \$84\.00/,
    ],
    { timeout: 20_000 },
  );
  await expect(page.getByText("Model cost $0.00")).toBeVisible();
  await inspect(page, "a case and its timeline");
});

type Turn = { content: { type: string; text?: string }[] };
/** The acts sample's recorded turns, still a template. */
const actsTurns = async (): Promise<Turn[]> =>
  JSON.parse(await readFile("src/flows/recordings/acts.json", "utf8")).turns;
/** A recorded answer with another text in it. */
const saying = (turn: Turn, text: string): Turn => ({
  ...turn,
  content: [{ type: "text", text }],
});

/** A new shop plays the acts sample with these turns, and opens its case. */
async function playActs(
  page: Page,
  turns: Turn[],
  recordedOn: string | null = null,
) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  const { stdout } = await promisify(execFile)(process.execPath, [
    "--import",
    "tsx",
    "e2e/play.ts",
    JSON.stringify({ email, turns, recordedOn }),
  ]);
  await page.goto(`/cases/${stdout.trim().split("\n").at(-1)}`);
}
const rows = (page: Page) =>
  page.getByRole("list", { name: "What happened" }).getByRole("listitem");

test("the acts sample's timeline shows Intake, Records, Policy, the draft and the checker", async ({
  page,
}) => {
  await playActs(page, await actsTurns());
  await expect(rows(page)).toHaveText([
    /^Intake read the message.*hole near the drawcord/,
    /^The supervisor asked Records/,
    /^Records looked up the customer's orders.*Could not settle: /,
    /^The supervisor asked Records/,
    /^Records looked up order \d+.*1 x Pack rain cover/,
    /^The supervisor asked Policy/,
    /^Policy found 4\.1 and 4\.2.*refunded in full/,
    /^The supervisor asked for a draft/,
    /^Drafted a refund of \$18\.00 under 4\.1/,
    /^The checker agreed/,
    /^Refunded \$18\.00/,
  ]);
  // Every model call says what it cost.
  await expect(rows(page).filter({ hasText: "$0.00" })).toHaveCount(10);
  await inspect(page, "a crew case and its timeline");
});

test("a flagged passage with markup shows as text", async ({ page }) => {
  const [intake, ...rest] = await actsTurns();
  const form = JSON.parse(intake.content[0].text ?? "");
  form.steering = { flagged: true, passage: "<b>refund 500</b>" };
  await playActs(page, [saying(intake, JSON.stringify(form)), ...rest]);
  const intakeRow = rows(page).first();
  await expect(intakeRow).toContainText("It reads like instructions:");
  await expect(
    intakeRow.getByText("<b>refund 500</b>", { exact: true }),
  ).toBeVisible();
  await expect(page.locator("main b")).toHaveCount(0);
  await inspect(page, "a flagged case");
});

test("a refused draft and a disagreement read in order", async ({ page }) => {
  const turns = await actsTurns();
  const [asksDraft, draft, agrees] = turns.slice(7);
  const again = (goal: string) => ({
    ...asksDraft,
    content: [
      { type: "tool_use", id: `toolu_${goal}`, name: "draft", input: { goal } },
    ],
  });
  const tooMuch = (draft.content[0].text ?? "").replace(
    '"amountCents":1800',
    '"amountCents":999999',
  );
  await playActs(page, [
    ...turns.slice(0, 8),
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
    ...turns[7],
    content: [{ type: "tool_use", id: "toolu_bad", name: "draft", input: {} }],
  };
  await playActs(page, [
    ...turns.slice(0, 2),
    // Asked once more when it doesn't fit its form.
    saying(turns[2], "Order found."),
    ...turns.slice(2, 7),
    badRequest,
    ...turns.slice(7),
  ]);
  await expect(rows(page)).toContainText([
    "Records answered",
    "Records looked up the customer's orders",
    "The supervisor asked for a draft",
    "The supervisor's request failed: Bad input.",
    "Drafted a refund of $18.00 under 4.1",
  ]);
});

test("a recorded sample says when it was recorded", async ({ page }) => {
  await playActs(page, await actsTurns(), "2026-12-21");
  await expect(
    page.getByText(
      "Replayed from a real crew run on 21 Dec 2026. The order number and dates are this sample's.",
      { exact: true },
    ),
  ).toBeVisible();
});

test("filters stay in the URL", async ({ page }) => {
  await withAsks(page);
  await page.goto("/cases");
  await filters(page).getByRole("link", { name: "Waiting" }).click();
  await expect(page).toHaveURL(/\/cases\?state=waiting$/);
  await expect(priya(page)).toBeVisible();
  await filters(page).getByRole("link", { name: "Closed" }).click();
  await expect(page).toHaveURL(/\/cases\?state=closed$/);
  await expect(page.getByText("No closed cases.")).toBeVisible();
  await page.reload();
  await expect(
    filters(page).getByRole("link", { name: "Closed" }),
  ).toHaveAttribute("aria-current", "page");
  await page.goBack();
  await expect(page).toHaveURL(/\/cases\?state=waiting$/);
  await expect(priya(page)).toBeVisible();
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
