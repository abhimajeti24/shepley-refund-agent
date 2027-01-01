import { createHash, randomUUID } from "node:crypto";
import {
  Client,
  type OAuthClientProvider,
  StreamableHTTPClientTransport,
  UnauthorizedError,
} from "@modelcontextprotocol/client";
import type { Page } from "@playwright/test";
import pg from "pg";
import { toolExample } from "../src/site/docs";
import {
  askForLink,
  expect,
  linkFor,
  nameWorkspace,
  newEmail,
  signedInADayAgo,
  signInAsNewPerson,
  tabTo,
  test,
  withAsks,
} from "./fixtures";
import { inspect } from "./inspect";

// A person connects an AI app. The app is made up, and so is the site that the
// browser goes back to: nothing here leaves this computer.

const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const heading = (page: Page, name: string | RegExp) =>
  page.getByRole("heading", { level: 1, name });

const VERIFIER = "x".repeat(43);

/** An app the server knows already, so that it asks no address for a document. */
async function anApp(
  name = "Some App",
  redirect?: string,
  site = `https://${randomUUID()}.example.com`,
  path = "app.json",
) {
  const client = `${site}/${path}`;
  const back = redirect ?? `${site}/back`;
  const resource = `${process.env.BETTER_AUTH_URL}/mcp`;
  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  await db.query(
    `insert into auth.oauth_client (id, client_id, name, redirect_uris,
       token_endpoint_auth_method, grant_types, response_types,
       application_type, created_at, updated_at)
     values ($1, $1, $2, $3, 'none', '{authorization_code,refresh_token}',
       '{code}', 'native', now(), now())`,
    [client, name, [back]],
  );
  await db.query(
    `insert into auth.oauth_client_resource (id, client_id, resource_id)
     values ($1, $1, $2)`,
    [client, resource],
  );
  await db.end();
  const asked = new URLSearchParams({
    response_type: "code",
    client_id: client,
    redirect_uri: back,
    state: "st4te",
    scope: "shepley:read shepley:samples offline_access",
    resource,
    code_challenge: createHash("sha256").update(VERIFIER).digest("base64url"),
    code_challenge_method: "S256",
  });
  return {
    client,
    host: new URL(site).host,
    back,
    way: `/api/auth/oauth2/authorize?${asked}`,
  };
}
/** Stands in for the site or the program that the browser goes back to. */
const waitsAt = (page: Page, back: string) =>
  page.route(`${back}?**`, (route) =>
    route.fulfill({
      contentType: "text/html",
      body: "<h1>Back in the app</h1>",
    }),
  );
const cameBack = async (page: Page) => {
  await expect(heading(page, "Back in the app")).toBeVisible();
  return Object.fromEntries(new URL(page.url()).searchParams);
};

test("signed out, somebody signs in by the mail's link in another tab, and connects", async ({
  page,
  context,
}) => {
  const app = await anApp();
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await context.clearCookies();

  await page.goto(app.way);
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await askForLink(page, email);
  const tab = await context.newPage();
  await waitsAt(tab, app.back);
  await tab.goto(await linkFor(email));
  await button(tab, "Sign in to Shepley").click();
  await expect(heading(tab, "Connect Some App to Shepley")).toBeVisible();
  const main = tab.getByRole("main");
  await expect(main).toContainText(`Some App, from ${app.host}`);
  await expect(main).toContainText("so check its whole address:");
  await expect(main.getByText(app.client, { exact: true })).toBeVisible();
  await expect(main).toContainText("Tarn & Field");
  await expect(main).toContainText(`Signed in as ${email}`);
  await inspect(tab, "the page of agreement");

  // By keyboard alone.
  await tabTo(tab, button(tab, "Connect"));
  await tab.keyboard.press("Enter");
  expect(await cameBack(tab)).toMatchObject({
    code: expect.any(String),
    state: "st4te",
  });
  // The same again asks again.
  await tab.goto(app.way);
  await expect(heading(tab, "Connect Some App to Shepley")).toBeVisible();
});

test("two apps of one host and one name: the address tells which one ends", async ({
  page,
}) => {
  const site = `https://${randomUUID()}.example.com`;
  const two = [
    await anApp("Helper", undefined, site, "helper/app.json"),
    await anApp("Helper", undefined, site, "mallory/app.json"),
  ];
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await waitsAt(page, two[0].back);
  for (const app of two) {
    await page.goto(app.way);
    await expect(page.getByRole("main")).toContainText(app.client);
    await button(page, "Connect").click();
    await cameBack(page);
  }
  await page.goto("/account");
  const apps = page.getByRole("region", { name: "Connected apps" });
  await inspect(page, "two apps that look alike");
  await button(page, `Disconnect Helper from ${two[1].client}`).click();
  await expect(
    apps.getByText(
      `Helper from ${two[1].client} is disconnected. Its calls are refused from now on.`,
    ),
  ).toBeInViewport();
  // The other one stands alone now, so its host is enough.
  await expect(
    button(page, `Disconnect Helper from ${two[0].host}`),
  ).toBeVisible();
  await expect(apps.getByRole("button")).toHaveCount(1);
});

test("Cancel tells the app no, and a program on this computer comes with a warning", async ({
  page,
}) => {
  const app = await anApp("Terminal", "http://localhost:3118/callback");
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await waitsAt(page, app.back);
  await page.goto(app.way);
  await expect(page.getByRole("main")).toContainText(
    "It runs on this computer. Go on only if you started it there.",
  );
  await tabTo(page, button(page, "Cancel"));
  await page.keyboard.press("Enter");
  expect(await cameBack(page)).toMatchObject({
    error: "access_denied",
    state: "st4te",
  });
});

test("a very long name and a long host stay inside a small phone", async ({
  page,
}) => {
  const app = await anApp("W".repeat(200));
  await signInAsNewPerson(page);
  await nameWorkspace(page, "M".repeat(60));
  await page.goto(app.way);
  await expect(heading(page, /^Connect W+… to Shepley$/)).toBeVisible();
  await inspect(page, "an app with a long name");
});

test("a guest reads that an account is needed, and gets to the question with one", async ({
  page,
}) => {
  const app = await anApp();
  await page.goto("/sign-in");
  await button(page, "Open a guest shop").click();
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
  await page.goto(app.way);
  await expect(heading(page, "Apps connect to an account")).toBeVisible();
  await expect(button(page, "Connect")).toHaveCount(0);
  await inspect(page, "a guest at the page of agreement");
  await page.getByRole("link", { name: "Sign in", exact: true }).click();
  const email = newEmail();
  await askForLink(page, email);
  await page.goto(await linkFor(email));
  await button(page, "Sign in to Shepley").click();
  // A new account has no workspace yet.
  await expect(heading(page, "Apps connect to a workspace")).toBeVisible();
  await inspect(page, "somebody without a workspace at the page of agreement");
  await expect(
    page.getByRole("link", { name: "Open a workspace" }),
  ).toHaveAttribute("href", "/welcome");
});

test("a sign-in from a day ago is asked for again, and another account can be used", async ({
  page,
}) => {
  const app = await anApp();
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto(app.way);
  await expect(heading(page, "Connect Some App to Shepley")).toBeVisible();
  await signedInADayAgo(email);
  // The page was open since: the press is refused, and leads to signing in.
  await button(page, "Connect").click();
  await expect(page).toHaveURL(/\/sign-in\?next=.*again=1$/);
  await askForLink(page, email);
  await page.goto(await linkFor(email));
  await button(page, "Sign in to Shepley").click();
  await expect(heading(page, "Connect Some App to Shepley")).toBeVisible();
  await button(page, "Use another account").click();
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  await expect(page.getByLabel("Email")).toBeVisible();
});

test("somebody else signed in in another tab: the press in the first one connects nothing, and shows who it is now", async ({
  page,
  context,
}) => {
  const app = await anApp();
  const first = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.goto(app.way);
  const main = page.getByRole("main");
  await expect(main).toContainText(`Signed in as ${first}`);

  const tab = await context.newPage();
  await tab.goto(app.way);
  await button(tab, "Use another account").click();
  await expect(tab).toHaveURL(/\/sign-in\?next=/);
  const second = newEmail();
  await askForLink(tab, second);
  await tab.goto(await linkFor(second));
  await button(tab, "Sign in to Shepley").click();
  await tab.getByRole("link", { name: "Open a workspace" }).click();
  await nameWorkspace(tab, "Another Shop");

  await expect(main).toContainText(`Signed in as ${first}`);
  await waitsAt(page, app.back);
  await button(page, "Connect").click();
  await expect(main).toContainText(`Signed in as ${second}`);
  await expect(main).toContainText("your workspace Another Shop.");
  await tab.goto("/account");
  const apps = tab.getByRole("region", { name: "Connected apps" });
  await expect(apps).toContainText("No AI app is connected.");

  // Now they have read whose workspace it is.
  await button(page, "Connect").click();
  expect(await cameBack(page)).toMatchObject({ code: expect.any(String) });
  await tab.reload();
  await expect(apps).toContainText(`Some App from ${app.host}`);
});

test("a request that is wrong ends in words, and not in JSON", async ({
  page,
}) => {
  const { way } = await anApp();
  for (const wrong of [
    way.replace(
      /redirect_uri=[^&]*/,
      "redirect_uri=https%3A%2F%2Fevil.example.com",
    ),
    way.replace(/client_id=[^&]*/, "client_id=nobody"),
    "/connect",
  ]) {
    await page.goto(wrong);
    await expect(heading(page, "This app is not connected")).toBeVisible();
  }
  await inspect(page, "a request that is wrong");
});

test("a connected app reads the policy and starts a sample case at /mcp, until the agreement ends", async ({
  page,
  playwright,
}) => {
  const app = await anApp();
  await signInAsNewPerson(page);
  await nameWorkspace(page);
  await waitsAt(page, app.back);
  await page.goto(app.way);
  await button(page, "Connect").click();
  const { code } = await cameBack(page);

  // The app's own server: it has no cookie of the person.
  const site = process.env.BETTER_AUTH_URL as string;
  const server = await playwright.request.newContext();
  const tokens = await server.post(`${site}/api/auth/oauth2/token`, {
    form: {
      grant_type: "authorization_code",
      client_id: app.client,
      redirect_uri: app.back,
      code,
      code_verifier: VERIFIER,
      resource: `${site}/mcp`,
    },
  });
  const { access_token } = await tokens.json();
  const call = (
    authorization: string,
    args: Record<string, string> = {},
    name = "get_policy",
  ) =>
    server.post(`${site}/mcp`, {
      headers: {
        ...(authorization && { authorization }),
        accept: "application/json, text/event-stream",
      },
      data: {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name, arguments: args },
      },
    });
  const read = await call(`Bearer ${access_token}`);
  expect(read.status()).toBe(200);
  expect(await read.text()).toContain("policy_version");
  expect(read.headers()["cache-control"]).toBe("private, no-store");
  // The proxy, which takes in 10 MB before anybody looks, is not in front.
  expect(read.headers()).not.toHaveProperty("content-security-policy");
  const big = await call(`Bearer ${access_token}`, {
    more: "x".repeat(70_000),
  });
  expect(big.status()).toBe(413);
  // And the next request on that connection is answered.
  const none = await call("");
  expect(none.status()).toBe(401);
  expect(none.headers()["www-authenticate"]).toContain(
    `resource_metadata="${site}/.well-known/oauth-protected-resource/mcp"`,
  );
  expect((await server.get(`${site}/mcp`)).status()).toBe(405);
  // The person's own browser, signed in, opens nothing here.
  const own = await page.request.post(`${site}/mcp`, { data: {} });
  expect(own.status()).toBe(401);

  // The app starts a sample case, and the person opens its page by the link.
  const sample = await call(
    `Bearer ${access_token}`,
    { sample: "asks" },
    "start_sample_case",
  );
  // It comes as an event, whose one line of data is the answer.
  const [, data] = /^data: (.*)$/m.exec(await sample.text()) ?? [];
  const { link } = JSON.parse(data).result.structuredContent;
  await page.goto(link);
  await expect(heading(page, "Tent arrived torn")).toBeVisible();

  const db = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await db.connect();
  await db.query("delete from auth.oauth_consent where client_id = $1", [
    app.client,
  ]);
  await db.end();
  expect((await call(`Bearer ${access_token}`)).status()).toBe(401);
  await server.dispose();
});

test("the official client connects, lists what waits, and is refused once the person ends it", async ({
  page,
}) => {
  const app = await anApp("Helper");
  await withAsks(page);

  // The app, as the official client has it. It knows the address and no more.
  let sentTo: URL | undefined;
  let tokens: Awaited<ReturnType<OAuthClientProvider["tokens"]>>;
  let verifier = "";
  const authProvider: OAuthClientProvider = {
    redirectUrl: app.back,
    clientMetadataUrl: app.client,
    clientMetadata: { client_name: "Helper", redirect_uris: [app.back] },
    clientInformation: () => ({ client_id: app.client }),
    tokens: () => tokens,
    saveTokens: (got) => {
      tokens = got;
    },
    redirectToAuthorization: (url) => {
      sentTo = url;
    },
    saveCodeVerifier: (it) => {
      verifier = it;
    },
    codeVerifier: () => verifier,
  };
  const transport = () =>
    new StreamableHTTPClientTransport(
      new URL(`${process.env.BETTER_AUTH_URL}/mcp`),
      { authProvider },
    );
  const first = transport();
  await expect(
    new Client({ name: "Helper", version: "1" }).connect(first),
  ).rejects.toThrow(UnauthorizedError);
  if (!sentTo) throw new Error("the app sent the person nowhere");

  // The person agrees in their browser, and it goes back to the app.
  await waitsAt(page, app.back);
  await page.goto(sentTo.href);
  await button(page, "Connect").click();
  await cameBack(page);
  await first.finishAuth(new URL(page.url()).searchParams);
  const helper = new Client({ name: "Helper", version: "1" });
  await helper.connect(transport());
  const ask = () => helper.callTool({ name: "list_questions", arguments: {} });
  const { structuredContent: waiting } = await ask();
  // As the docs page shows it, but for its ids, its time and its link.
  const [was] = toolExample.answer.questions;
  expect(waiting).toEqual({
    ...toolExample.answer,
    questions: [
      {
        ...was,
        id: expect.stringMatching(/^ask_[\w-]+$/),
        case_id: expect.stringMatching(/^case_[\w-]+$/),
        asked_at: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
        link: expect.stringContaining("/asks/ask_"),
      },
    ],
  });

  // By keyboard alone.
  await page.goto("/account");
  const apps = page.getByRole("region", { name: "Connected apps" });
  await expect(apps).toContainText(`Helper from ${app.host}`);
  await expect(apps).toContainText(app.client);
  await expect(apps).toContainText(/Last used on \d+ \w+ \d{4}\./);
  const end = apps.getByRole("button", {
    name: `Disconnect Helper from ${app.host}`,
  });
  await tabTo(page, end);
  await page.keyboard.press("Enter");
  await expect(end).toHaveCount(0);
  await expect(apps).toContainText("No AI app is connected.");
  // Beside the heading, which has the focus: the list can be longer than a phone.
  await expect(
    apps.getByText(
      `Helper from ${app.host} is disconnected. Its calls are refused from now on.`,
    ),
  ).toBeInViewport();
  await expect(
    apps.getByRole("heading", { name: "Connected apps" }),
  ).toBeFocused();

  // The very next call is refused, though the token has most of its hour left.
  // The client then tries to renew it, gets nothing, and has to ask the person.
  sentTo = undefined;
  await expect(ask()).rejects.toThrow(UnauthorizedError);
  expect(sentTo).toBeDefined();
});
