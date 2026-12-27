import type { Locator, Page } from "@playwright/test";
import pg from "pg";
import {
  ACCOUNT,
  askForLink,
  expect,
  followLink,
  linkFor,
  nameWorkspace,
  newEmail,
  signInAsNewPerson,
  test,
} from "./fixtures";
import { inspect } from "./inspect";

/** A button or a link on the page itself, found by its words alone. */
const button = (page: Page, name: string) =>
  page.getByRole("main").getByRole("button", { name, exact: true });
const link = (page: Page, name: string | RegExp) =>
  page.getByRole("main").getByRole("link", { name });

test.describe("from the front page to a case that closes on their answer", () => {
  test.describe.configure({ timeout: 120_000 });

  /** Presses only what the screen names. No step opens an address. */
  async function followTheScreen(page: Page) {
    const main = page.getByRole("main");
    await expect(main).toContainText("The sample case shows how");
    await button(page, "Run a sample case").click();
    await link(page, /^Refund \$95\.00 on order \d+\?/).click({
      timeout: 30_000,
    });
    await button(page, "Approve refund of $95.00").click();
    await expect(main).toContainText("Use this answer next time?");
    await button(page, "Save answer").click();

    const next =
      "Saved. Shepley will use it from now on. Run a sample case: this answer should close it by itself.";
    await expect(main.getByText(next)).toBeInViewport();
    await button(page, "Run a sample case").click();
    await expect(page).toHaveURL(/\/asks$/);
    await expect(
      main.getByText(
        "Started. A saved answer covers this one, so it should close by itself.",
      ),
    ).toBeInViewport();
    // What it said about this sample is not true of the one after it.
    await expect(main.getByText("Run a sample case:")).toHaveCount(0);
    await link(page, "Open the case").click();

    const rows = page
      .getByRole("list", { name: "What happened" })
      .getByRole("listitem");
    await expect(rows.last()).toContainText("Refunded $54.00", {
      timeout: 40_000,
    });
    await expect(rows.filter({ hasText: /^Asked:/ })).toHaveCount(0);
    const used = rows.nth(-2);
    await expect(used).toContainText(
      "Count the 30 days from delivery, not from the order.",
    );
    await expect(used.getByText("Used a saved answer")).toHaveCSS(
      "background-color",
      "rgb(249, 180, 194)",
    );
  }

  test("a new person gets from signing up to a case that closes on their answer", async ({
    page,
  }) => {
    await page.goto("/");
    await page.getByRole("link", { name: "Sign in" }).click();
    const email = newEmail();
    await askForLink(page, email);
    await followLink(page, await linkFor(email));
    await nameWorkspace(page);
    // On a slow line the old page and its buttons stay a while.
    await page.route("**/asks?_rsc=*", async (route) => {
      await page.waitForTimeout(1_000);
      await route.continue();
    });
    await followTheScreen(page);
    await page.unrouteAll({ behavior: "ignoreErrors" });
  });

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 375, height: 700 } });
    test("so does a guest", async ({ page }) => {
      await page.goto("/");
      await page
        .getByRole("button", { name: "Open a guest shop" })
        .first()
        .click();
      await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });
      await followTheScreen(page);
    });
  });

  test("a limit in the way says so where the offer would be, and when the question comes up", async ({
    page,
  }) => {
    const main = page.getByRole("main");
    const menu = page.getByRole("navigation", { name: "Main" });
    async function limitTo(amount: string) {
      await menu.getByRole("link", { name: "Settings" }).click();
      await page
        .getByRole("navigation", { name: "Settings" })
        .getByRole("link", { name: "Limits" })
        .click();
      await main.getByRole("textbox", { name: "Refund" }).fill(amount);
      await button(page, "Save limits").click();
      await expect(main.getByText(/^Version \d is saved\./)).toBeVisible();
      await menu.getByRole("link", { name: "Asks" }).click();
    }
    await signInAsNewPerson(page);
    await nameWorkspace(page);
    await limitTo("50");
    await button(page, "Run a sample case").click();
    // On a phone the decision fills the screen.
    await page.setViewportSize({ width: 375, height: 700 });
    await link(page, /^Refund \$95\.00 on order \d+\?/).click({
      timeout: 30_000,
    });
    await button(page, "Approve refund of $95.00").click();
    const why = main.getByText(
      "This one stopped at your limit, so there is no answer to save. The policy's own question comes up once the limit is $95.00 or more.",
    );
    await expect(why).toBeFocused();
    await expect(why).toBeInViewport();
    await expect(button(page, "Go on")).toBeInViewport({ ratio: 1 });
    await expect(button(page, "Undo")).toBeVisible();
    await expect(button(page, "Save answer")).toHaveCount(0);
    await expect(link(page, "Open Limits")).toHaveAttribute("href", "/limits");
    await inspect(page, "an ask that stopped at a limit");
    await button(page, "Go on").click();
    await expect(main.getByText("Nothing needs you.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Asks" })).toBeFocused();

    // With the limit there, the next one comes to the policy's question.
    await page.setViewportSize({ width: 1280, height: 720 });
    await limitTo("95");
    await button(page, "Run a sample case").click();
    await expect(
      main.getByText("Started. If it needs a person, it will wait here."),
    ).toBeVisible();
    await button(page, "Approve refund of $54.00").click({ timeout: 30_000 });
    await expect(
      page.getByRole("heading", { name: "Use this answer next time?" }),
    ).toBeFocused();
  });
});

test("a new person reaches a full shop", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Sign in" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  const email = newEmail();
  await expect(page.getByLabel("Email")).toHaveAccessibleDescription(
    "For people who are invited or have an account. Everyone else can open a guest shop below.",
  );
  await askForLink(page, email);
  await expect(page.getByRole("main")).toContainText(
    `If ${email} is invited or has an account, a sign-in link is on its way. It works once, for 10 minutes.`,
  );
  await expect(page.getByRole("main")).toContainText(
    "Nothing there after a few minutes? Look in spam, or send it again.",
  );
  await followLink(page, await linkFor(email));
  await nameWorkspace(page);
  await expect(page.getByText("No asks yet.")).toBeVisible();
  await page.getByRole("link", { name: "Orders" }).click();
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  await expect(page.getByRole("row")).toHaveCount(51); // 50 orders and the column names
  await page.goto("/shop/10482");
  await expect(
    page.getByRole("heading", { name: "Order 10482" }),
  ).toBeVisible();
  await expect(page.getByText("Beck 2 tent")).toBeVisible();
  await expect(page.getByText("9 days late")).toBeVisible();
});

test("signed in without a workspace goes to welcome", async ({ page }) => {
  await signInAsNewPerson(page);
  for (const path of [
    "/asks",
    "/shop",
    "/shop/10482",
    "/account",
    "/sign-in",
  ]) {
    await page.goto(path);
    await expect(page).toHaveURL(/\/welcome$/);
  }
});

test("signed out goes to sign-in, and back to the page first asked for", async ({
  page,
}) => {
  await page.goto("/shop?cursor=10433");
  await expect(page).toHaveURL(/\/sign-in\?next=/);
  const email = newEmail();
  await askForLink(page, email);
  const link = new URL(await linkFor(email));
  expect(link.searchParams.get("callbackURL")).toBe("/shop?cursor=10433");
});

test("a used link explains itself and offers a new one", async ({
  page,
  browser,
}) => {
  const email = newEmail();
  await page.goto("/sign-in");
  await askForLink(page, email);
  const link = await linkFor(email);
  await followLink(page, link);
  await expect(page).toHaveURL(/\/welcome$/);

  const other = await browser.newPage();
  await followLink(other, link);
  await expect(
    other.getByText(
      "This link has expired or was already used. Send a new one.",
    ),
  ).toBeVisible();
  await expect(other.getByRole("button", { name: "Send link" })).toBeVisible();
  await other.close();
});

test("a mail scanner that opens the link does not use it up", async ({
  page,
  browser,
}) => {
  const email = newEmail();
  await page.goto("/sign-in");
  await askForLink(page, email);
  const link = await linkFor(email);
  // Some scanners only fetch the address, others load it in a real browser.
  const scanner = await browser.newPage();
  await scanner.request.get(link);
  await scanner.goto(link, { waitUntil: "networkidle" });
  await scanner.close();

  await page.goto(link);
  await page.getByRole("button", { name: "Sign in to Shepley" }).dblclick();
  await expect(page).toHaveURL(/\/welcome$/);
});

test("a workspace whose confirmation got lost is opened, not made twice", async ({
  page,
}) => {
  await signInAsNewPerson(page);
  await page.route("**/api/auth/organization/create", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await nameWorkspace(page);
  await page.goto("/shop");
  await expect(page.getByRole("row")).toHaveCount(51);
});

test("a workspace that could not be made says so, and can be tried again", async ({
  page,
}) => {
  await signInAsNewPerson(page);
  await page.route("**/api/auth/organization/create", (route) => route.abort());
  await page.getByLabel("Workspace name").fill("Tarn & Field");
  await page.getByRole("button", { name: "Create workspace" }).click();
  await expect(
    page.getByText("The workspace wasn't created. Try again."),
  ).toBeVisible();
  await page.unroute("**/api/auth/organization/create");
  await nameWorkspace(page);
});

test("too many requests says to wait, and keeps the address", async ({
  page,
}) => {
  const email = newEmail();
  await page.goto("/sign-in");
  for (let i = 0; i < 3; i++) {
    await askForLink(page, email);
    await page.getByRole("button", { name: "Use another address" }).click();
  }
  await page.getByLabel("Email").fill(email);
  await page.getByRole("button", { name: "Send link" }).click();
  await expect(
    page.getByText("Too many tries. Wait a minute, then send it again."),
  ).toBeVisible();
  await expect(page.getByLabel("Email")).toHaveValue(email);
});

test("a passkey can be added, used to sign in, and removed", async ({
  page,
}) => {
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("WebAuthn.enable");
  await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  await page.getByRole("link", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText("No passkeys yet.")).toBeVisible();
  await page.getByRole("button", { name: "Add a passkey" }).click();
  await expect(page.getByText(/^Added \d/)).toBeVisible();

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/sign-in$/);
  await page.goto("/account");
  await page.getByRole("button", { name: "Use a passkey" }).click();
  await expect(page).toHaveURL(/\/account$/);
  await expect(page.getByText(email)).toBeVisible();

  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByText("No passkeys yet.")).toBeVisible();
});

// Sent by the browser itself, a form puts what was typed into the address, and
// so into the host's logs. Scripts that are off stand for scripts not yet ready.
test("before scripts run, a press sends nothing from sign-in or welcome", async ({
  page,
  browser,
}) => {
  await signInAsNewPerson(page);
  for (const [path, field, send, storageState] of [
    ["/sign-in", "Email", "Send link", undefined],
    [
      "/welcome",
      "Workspace name",
      "Create workspace",
      await page.context().storageState(),
    ],
  ] as const) {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      storageState,
    });
    const bare = await context.newPage();
    await bare.goto(path);
    const box = bare.getByLabel(field);
    await box.fill(newEmail());
    await expect(bare.getByRole("button", { name: send })).toBeDisabled();
    const sent: string[] = [];
    bare.on("request", (r) => sent.push(r.url()));
    await box.press("Enter");
    // A sent form would have left by now.
    await bare.waitForTimeout(1_000);
    expect(sent, path).toEqual([]);
    await expect(bare).toHaveURL(path);
    await context.close();
  }
});

async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 15; i++) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error(`Tab never reached ${target}`);
}

test("the whole first run works by keyboard alone", async ({ page }) => {
  const email = newEmail();
  await page.goto("/sign-in");
  await tabTo(page, page.getByLabel("Email"));
  await page.keyboard.type(email);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: "Check your email" }),
  ).toBeFocused();
  await page.goto(await linkFor(email));
  await tabTo(page, page.getByRole("button", { name: "Sign in to Shepley" }));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/welcome$/);
  await tabTo(page, page.getByLabel("Workspace name"));
  await page.keyboard.type("Keyboard shop");
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/asks$/, { timeout: 30_000 });

  await page.goto("/shop");
  await page.getByRole("row").nth(1).waitFor();
  await tabTo(page, page.getByRole("link", { name: "Skip to content" }));
  await page.keyboard.press("Enter");
  const first = page.getByRole("row").nth(1).getByRole("link");
  const number = await first.innerText();
  await tabTo(page, first);
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("heading", { name: `Order ${number}` }),
  ).toBeVisible();
});

test("a shop that was never filled can be filled", async ({ page }) => {
  const email = await signInAsNewPerson(page);
  await nameWorkspace(page);
  const owner = new pg.Client({
    connectionString: process.env.DATABASE_URL_OWNER,
  });
  await owner.connect();
  const mine = `workspace_id in (select m.organization_id from auth.member m
    join auth."user" u on u.id = m.user_id where u.email = $1)`;
  for (const table of ["shop_orders", "shop_customers", "shop_products"])
    await owner.query(`delete from ${table} where ${mine}`, [email]);
  await owner.end();

  await page.goto("/shop");
  await expect(page.getByText("No orders yet")).toBeVisible();
  await page.getByRole("button", { name: "Add the sample orders" }).click();
  await expect(page.getByRole("row")).toHaveCount(51, { timeout: 30_000 });
});

test.describe("looking around", () => {
  test.use({ storageState: ACCOUNT });

  test("older orders, and back to the newest", async ({ page }) => {
    await page.goto("/shop");
    const first = page.getByRole("row").nth(1).getByRole("link");
    await expect(first).toHaveText("11200");
    await expect(page.getByRole("link", { name: "Newest" })).toHaveCount(0);
    await page.getByRole("link", { name: "Older orders" }).click();
    await expect(first).toHaveText("11150");
    await page.getByRole("link", { name: "Newest" }).click();
    await expect(first).toHaveText("11200");
    await page.goto("/shop?cursor=10051");
    await expect(page.getByRole("row")).toHaveCount(51);
    await expect(page.getByRole("link", { name: "Older orders" })).toHaveCount(
      0,
    );
  });

  test("an order can be found by its number", async ({ page }) => {
    await page.goto("/shop");
    const field = page.getByLabel("Find an order");
    await field.fill("10482");
    await field.press("Enter");
    await expect(
      page.getByRole("heading", { name: "Order 10482" }),
    ).toBeVisible();

    await page.goto("/shop");
    await field.fill(" #10482 ");
    await page.getByRole("button", { name: "Find" }).click();
    await expect(page).toHaveURL(/\/shop\/10482$/);

    await page.goto("/shop");
    await field.fill("torn tent");
    await field.press("Enter");
    await expect(
      page.getByText("Use the order number, like 10482."),
    ).toBeVisible();
    await expect(field).toHaveValue("torn tent");
  });

  test("addresses that lead nowhere are a 404, never a crash", async ({
    page,
  }) => {
    for (const path of [
      "/shop/abc",
      "/shop/-1",
      "/shop/99999999999999999999",
      "/shop/99999",
      "/shop?cursor=abc",
      "/nothing-here",
    ]) {
      const res = await page.goto(path);
      expect(res?.status(), path).toBe(404);
      await expect(
        page.getByRole("heading", { name: "Page not found" }),
      ).toBeVisible();
    }
    await page.getByRole("link", { name: "Go to the front page" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(
      "It asks once.",
    );
  });

  test("fixed headers reach the browser on pages, data and files", async ({
    page,
    request,
  }) => {
    const script = page.waitForResponse(/_next\/static.*\.js/);
    const responses = [
      await page.goto("/shop"),
      await request.get("/api/shop/orders"),
      await script,
    ];
    for (const res of responses) {
      const headers = res?.headers() ?? {};
      expect(headers["x-content-type-options"]).toBe("nosniff");
      expect(headers["strict-transport-security"]).toContain("63072000");
    }
  });
});

test("a script that gets into the page does not run", async ({ browser }) => {
  // Its own page: the shared one would fail on the very error this looks for.
  const page = await browser.newPage();
  const refused = page.waitForEvent("console", (m) =>
    /content.security.policy/i.test(m.text()),
  );
  await page.goto("/sign-in");
  await page.evaluate(() => {
    document.body.insertAdjacentHTML(
      "beforeend",
      `<img src="data:," onerror="document.title = 'taken over'">`,
    );
  });
  await refused;
  await expect(page).toHaveTitle(/^Sign in/);
  await page.close();
});
