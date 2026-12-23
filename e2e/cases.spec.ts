import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import type { Page } from "@playwright/test";
import { costMicros, type ModelId } from "../src/agent/cost";
import { cost } from "../src/app/(app)/cases/state";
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

type Turn = {
  model: ModelId;
  usage: Anthropic.Usage;
  content: { type: string; text?: string }[];
};
/** A sample's recording, still a template. */
const recording = async (
  sample: "asks" | "acts",
): Promise<{ recordedOn: string; turns: Turn[] }> =>
  JSON.parse(await readFile(`src/flows/recordings/${sample}.json`, "utf8"));
const actsTurns = async () => (await recording("acts")).turns;
/** The case page's total, as the app prices the recorded run's usage. */
const recordedCost = async (sample: "asks" | "acts") => {
  const { turns } = await recording(sample);
  return `Model cost ${cost(turns.reduce((n, t) => n + costMicros(t.model, t.usage), 0))}`;
};
const modelCost = (page: Page) => page.getByText(/^Model cost \$/);
/** A turn's answer. A recorded one may think before it speaks. */
const textOf = (turn: Turn) =>
  turn.content.find((b) => b.type === "text")?.text ?? "";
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
