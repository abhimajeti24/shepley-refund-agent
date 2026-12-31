import { execFile } from "node:child_process";
import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import {
  type Browser,
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";
import pg from "pg";
import type { ModelId } from "../src/agent/cost";
import { caseOf, someone } from "../tests/helpers/customer";
import type { Told } from "./razorpay-stand-in";

export { expect };

/** A signed-in admin with a full sample shop, made once by account.setup.ts. */
export const ACCOUNT = ".local/e2e-account.json";

export const newEmail = () => `person-${randomUUID()}@example.com`;

/**
 * Rate limits count per internet address, so each test comes from its own.
 * Every page also fails its test on a policy violation, a crash or a
 * difference between what the server and the browser rendered.
 */
export const test = base.extend({
  extraHTTPHeaders: async ({ browserName: _ }, use) =>
    use({
      "x-forwarded-for": `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`,
    }),
  page: async ({ page }, use) => {
    const problems: string[] = [];
    page.on("pageerror", (e) => problems.push(String(e)));
    page.on("console", (m) => {
      if (/content.security.policy|hydrat/i.test(m.text()))
        problems.push(m.text());
    });
    await use(page);
    expect(problems).toEqual([]);
  },
});

/** Presses Tab until this has the focus. */
export async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 40; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${target}`);
}

export async function linkFor(email: string): Promise<string> {
  const file = process.env.MAIL_FILE as string;
  const mails = (await readFile(file, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as { to: string; text: string });
  const url = mails
    .findLast((mail) => mail.to === email)
    ?.text.match(/https?:\S+/)?.[0];
  if (!url) throw new Error(`no link was mailed to ${email}`);
  return url;
}

export async function askForLink(page: Page, email: string) {
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send link" }).click();
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeFocused();
}

/** Opens the mailed link and presses its button, as a person would. */
export async function followLink(page: Page, url: string) {
  await page.goto(url);
  await page.getByRole("button", { name: "Sign in to Shepley" }).click();
}

/** Signs in from scratch. Ends on the welcome screen, since a new person has no workspace. */
export async function signInAsNewPerson(page: Page, email = newEmail()) {
  await page.goto("/sign-in");
  await askForLink(page, email);
  await followLink(page, await linkFor(email));
  await expect(page).toHaveURL(/\/welcome$/);
  return email;
}

export async function nameWorkspace(page: Page, name = "Tarn & Field") {
  await page.getByLabel("Workspace name").fill(name);
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
}

/** A new shop on the Asks screen, with this many sample asks waiting. */
export async function withAsks(page: Page, count = 1) {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  for (let i = 0; i < count; i++) {
    await page.getByRole("button", { name: "Run a sample case" }).click();
    await expect(
      page.getByRole("navigation", { name: "Asks" }).getByRole("link"),
    ).toHaveCount(i + 1, { timeout: 30_000 });
  }
  return email;
}

export type Turn = {
  model: ModelId;
  usage: Anthropic.Usage;
  content: { type: string; text?: string }[];
};
/** A sample's recording, still a template. */
export const recording = async (
  sample: "asks" | "acts",
): Promise<{ recordedOn: string; turns: Turn[] }> =>
  JSON.parse(await readFile(`src/flows/recordings/${sample}.json`, "utf8"));
export const actsTurns = async () => (await recording("acts")).turns;
/** A turn's answer. A recorded one may think before it speaks. */
export const textOf = (turn: Turn) =>
  turn.content.find((b) => b.type === "text")?.text ?? "";
/** A recorded answer with another text in it. */
export const saying = (turn: Turn, text: string): Turn => ({
  ...turn,
  content: [{ type: "text", text }],
});

/** A new shop plays the acts sample with these turns, and opens its case. */
export async function playActs(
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

/** Leaves it unknown whether a closed case's action went out. */
export async function inDoubt(caseId: string) {
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  const { rowCount } = await db.query(
    `update executions set state = 'in_doubt' where proposal_id in
       (select id from proposals where case_id = $1)`,
    [caseId],
  );
  await db.query("update cases set state = 'in_doubt' where id = $1", [caseId]);
  await db.end();
  expect(rowCount).toBe(1);
}

/** One statement as the database's owner. It must change this many rows. */
async function changeRows(rows: number, statement: string, values: unknown[]) {
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  const { rowCount } = await db.query(statement, values);
  await db.end();
  expect(rowCount).toBe(rows);
}
const changeOne = (statement: string, values: unknown[]) =>
  changeRows(1, statement, values);
const shopOf = `select m.organization_id from auth.member m
  join auth."user" u on u.id = m.user_id where u.email = $1`;
/** Saves a version of the policy in this person's shop. */
export const savePolicy = (owner: string, version: number, reportDays = 30) =>
  changeOne(
    `insert into policy_versions (workspace_id, version, days, clauses, author)
     values ((${shopOf}), $2, $3, '[]', 'someone')`,
    [
      owner,
      version,
      JSON.stringify({
        returnDays: 30,
        reportDays,
        lostAfterDays: 7,
        priceClaimDays: 14,
      }),
    ],
  );
/** Saves the first version of the limits in this person's shop. */
export const saveLimits = (owner: string, values: object) =>
  changeOne(
    `insert into limits (workspace_id, version, values, author)
     values ((${shopOf}), 1, $2, 'someone')`,
    [owner, JSON.stringify(values)],
  );
/** Makes this person's one sign-in a day old. By this machine's clock, as the app does. */
export const signedInADayAgo = (email: string) =>
  changeOne(
    `update auth.session set created_at = $2
     where user_id = (select id from auth."user" where email = $1)`,
    [email, new Date(Date.now() - 24 * 3_600_000)],
  );
/** Changes the one answer of this person's shop. */
export const changeAnswer = (owner: string, set: string) =>
  changeOne(`update answers set ${set} where workspace_id = (${shopOf})`, [
    owner,
  ]);

/** Changes the one subscription of this person's shop, as `set` says. */
export const changePlan = (owner: string, set: string) =>
  changeOne(
    `update auth.subscription set ${set} where organization_id = (${shopOf})`,
    [owner],
  );
/** Tells the stand-in for Razorpay what to answer about this one, and gives what it has. */
export async function tell(
  id: string,
  told: Partial<Told> = {},
): Promise<Told> {
  const res = await fetch(`${process.env.RAZORPAY_API}/told/${id}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(told),
  });
  return (await res.json()) as Told;
}
/** Opens cases in this person's shop that wait for someone, with no run. */
export const openCases = (owner: string, count: number) =>
  changeRows(
    count,
    `insert into cases (workspace_id, id, from_email, subject, message, state)
     select (${shopOf}), gen_random_uuid(), 'kim@example.com', 'Hat', 'Torn.', 'waiting'
     from generate_series(1, $2::int)`,
    [owner, count],
  );

export const setRole = (email: string, role: string) =>
  changeOne(
    `update auth.member set role = $2
     where user_id = (select id from auth."user" where email = $1)`,
    [email, role],
  );
/** Stores keys in this person's shop that open nothing: nobody has their text. */
export const addKeys = (
  owner: string,
  count: number,
  state: "active" | "revoked",
) =>
  changeRows(
    count,
    `insert into auth.api_key
       (id, organization_id, name, prefix, hash, revoked_at)
     select gen_random_uuid(), (${shopOf}), 'Shop ' || n, 'shp_example' || n % 10,
       gen_random_uuid(), case when $3 then now() end
     from generate_series(1, $2) n`,
    [owner, count, state === "revoked"],
  );

/** Declines a case's one ask, and leaves the case parked with no other yet. */
export const declinedAndParked = (caseId: string) =>
  changeOne(
    `insert into decisions (workspace_id, ask_id, choice, reason, user_id)
     select workspace_id, id, 'decline', 'Not this time.', 'someone'
     from asks where case_id = $1`,
    [caseId],
  );
/** Has a case's crew give these answers instead of asking a model. */
export const answers = (caseId: string, turns: object[]) =>
  changeOne("update cases set replay = $2 where id = $1", [
    caseId,
    JSON.stringify({ turns }),
  ]);
/** Makes the copy of the orders of who wrote this case two minutes older. */
export const copiedEarlier = (caseId: string) =>
  changeOne(
    `update shop_customers p set copied_at = copied_at - interval '2 minutes'
     from cases c where c.id = $1
       and p.workspace_id = c.workspace_id and p.id = c.customer_id`,
    [caseId],
  );
/** Puts a case's one ask again. */
export const askedAgain = (caseId: string) =>
  changeOne(
    `insert into asks
       (workspace_id, id, case_id, proposal_id, rule, question, found, would_do)
     select workspace_id, id || '_again', case_id, proposal_id, rule, question,
       found, would_do
     from asks where case_id = $1`,
    [caseId],
  );

/** Makes a case's one draft one about three of its item. */
export const threeOf = (caseId: string) =>
  changeOne(
    `update proposals set lines = jsonb_set(lines, '{0,quantity}', '3')
     where case_id = $1`,
    [caseId],
  );

/** Makes an ask one that was asked for this reason. */
export const askedFor = (askId: string, rule: string) =>
  changeOne("update asks set rule = $2 where id = $1", [askId, rule]);

/** Makes the case of an ask one that was opened under this version of the policy. */
export const askedUnder = (askId: string, version: number) =>
  changeOne(
    `update cases set policy_version = $2
     where id = (select case_id from asks where id = $1)`,
    [askId, version],
  );

/**
 * Opens two cases in this person's store that they approved 91 days ago, and
 * deletes the customer's words from the first, as `daily` does.
 */
export async function blankedCase(owner: string) {
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  const { rows } = await db.query(shopOf, [owner]);
  const ws = rows[0].organization_id;
  const [gone, kept] = [someone(), someone()];
  await caseOf(db, ws, gone);
  await caseOf(db, ws, kept, { id: "case2", customer: "c2", orders: [2001] });
  await db.query(
    `update decisions set choice = 'approve', reason = null,
       proposal_id = replace(ask_id, '-a1', '-p1'),
       user_id = (select id from auth."user" where email = $2)
     where workspace_id = $1`,
    [ws, owner],
  );
  await db.query("select set_config('app.workspace_id', $1, false)", [ws]);
  const { rows: said } = await db.query("select blank_case('case1') as done");
  await db.end();
  expect(said).toEqual([{ done: true }]);
  return { gone, kept };
}

/** Makes a case one that was opened under these versions, 1 and 0 being built in. */
export async function underVersions(
  caseId: string,
  policy: number,
  limits: number,
) {
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  const days = {
    returnDays: 45,
    reportDays: 30,
    lostAfterDays: 7,
    priceClaimDays: 14,
  };
  await db.query(
    `insert into policy_versions (workspace_id, version, days, clauses, author)
     select workspace_id, 3, $2, '[]', 'someone' from cases where id = $1
     on conflict do nothing`,
    [caseId, JSON.stringify(days)],
  );
  await db.query(
    `insert into limits (workspace_id, version, values, author)
     select workspace_id, 2, '{}', 'someone' from cases where id = $1
     on conflict do nothing`,
    [caseId],
  );
  const { rowCount } = await db.query(
    "update cases set policy_version = $2, limits_version = $3 where id = $1",
    [caseId, policy, limits],
  );
  await db.end();
  expect(rowCount).toBe(1);
}

/** Runs `pnpm invite` with these words, without pnpm. */
export async function invite(...words: string[]) {
  const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
  const [, ...given] = scripts.invite.split(" ");
  await promisify(execFile)(process.execPath, [...given, ...words]);
}
/** One store has one workspace, and each test needs its own. This one has no app. */
export const newStore = () => `example-store-${randomUUID()}.myshopify.com`;
/** Someone signed in who is invited for a store of their own, on the welcome screen. */
export async function invited(page: Page, role = "admin", store = newStore()) {
  const email = newEmail();
  await invite(email, "--store", store, "--role", role);
  await signInAsNewPerson(page, email);
  return { email, store };
}
/** The address of whoever is signed in there. */
export const emailOf = async (page: Page): Promise<string> =>
  (await (await page.request.get("/api/auth/get-session")).json()).user.email;

/** Someone else, signed in from their own address, added to `owner`'s shop. */
export async function colleague(browser: Browser, owner: string, role: string) {
  const context = await browser.newContext({
    extraHTTPHeaders: { "x-forwarded-for": `10.9.${randomInt(256)}.7` },
  });
  const page = await context.newPage();
  const email = await signInAsNewPerson(page);
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  await db.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     select 'm_' || u.id, m.organization_id, u.id, $3, now()
     from auth."user" u, auth.member m join auth."user" o on o.id = m.user_id
     where u.email = $1 and o.email = $2`,
    [email, owner, role],
  );
  await db.end();
  return page;
}
