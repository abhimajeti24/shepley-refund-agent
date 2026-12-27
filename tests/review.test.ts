import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { inspect } from "node:util";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import Account from "@/app/(app)/(settings)/account/page";
import ReviewPage, { metadata } from "@/app/(auth)/review/page";
import SignIn from "@/app/(auth)/sign-in/page";
import Privacy from "@/app/(site)/privacy/page";
import robots from "@/app/robots";
import { requireMember } from "@/auth/guard";
import { currentUser, pageMember } from "@/auth/page";
import { auth } from "@/auth/server";
import { authTransaction, withWorkspace } from "@/db/client";
import { shopOrders } from "@/db/schema";
import { leave } from "@/leaving/close";
import { env } from "@/lib/env";
import { REVIEW } from "@/review/plugin";
import { seedSampleShop } from "@/shop/seed";
import {
  createWorkspace,
  getSession,
  newAddress,
  newEmail,
  post,
  signIn,
} from "./helpers/auth";
import { owner } from "./helpers/db";

let asking = new Headers();
vi.mock("next/headers", () => ({ headers: async () => asking }));
vi.mock("next/navigation", async (real) => ({
  ...(await real<typeof import("next/navigation")>()),
  useRouter: () => ({}),
  usePathname: () => "/sign-in",
}));
// What goes on after an answer. On Vercel this keeps the function alive.
const later = vi.hoisted(() => [] as Promise<unknown>[]);
vi.mock("@vercel/functions", async (real) => ({
  ...(await real<typeof import("@vercel/functions")>()),
  waitUntil: (work: Promise<unknown>) => {
    later.push(work);
  },
}));
// Works as it is, until a test makes one call of it fail.
vi.mock("@/shop/seed", async (real) => {
  const it = await real<typeof import("@/shop/seed")>();
  return { ...it, seedSampleShop: vi.fn(it.seedSampleShop) };
});

// Made up, for this file alone.
const username = "shepley-review";
const password = "made-up-for-unit-tests";
const pair = { username, password };
const hash = createHash("sha256")
  .update(`${username}:${password}`)
  .digest("hex");

const forgetTries = () =>
  owner.query("delete from auth.rate_limit where key like 'review:%'");
const tries = async () =>
  (
    await owner.query(
      "select count from auth.rate_limit where key like 'review:%'",
    )
  ).rows;
/** As if nobody had ever logged in. */
const forgetShop = async () => {
  await owner.query("delete from auth.organization where id = $1", [REVIEW]);
  await owner.query(`delete from auth."user" where id = $1`, [REVIEW]);
};
beforeEach(async () => {
  env.REVIEW_LOGIN = hash;
  await forgetTries();
});
afterEach(() => {
  asking = new Headers();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.restoreAllMocks();
});
afterAll(() => {
  env.REVIEW_LOGIN = undefined;
});

/** Each from an address of its own, unless the headers name one. */
const login = (body: unknown = pair, headers?: Headers) =>
  post("/sign-in/review", body, headers);
const answer = async (res: Response) => [
  res.status,
  await res.json().catch(() => null),
];
const WRONG = [401, { code: "WRONG" }];
const cookieOf = (res: Response) =>
  new Headers({
    cookie:
      res.headers
        .getSetCookie()
        .findLast((c) => c.includes("session_token"))
        ?.split(";")[0] ?? "",
  });
/** Logs in, and gives what the browser then has. */
async function reviewer(headers?: Headers) {
  const res = await login(pair, headers);
  expect(res.status).toBe(200);
  return cookieOf(res);
}
const orders = () => withWorkspace(REVIEW, (tx) => tx.$count(shopOrders));
const rows = async () =>
  (
    await owner.query(
      `select u.id as user_id, u.name, u.email, u.guest, o.id as shop_id,
         o.name as shop, m.role, m.ask_mail
       from auth."user" u
         left join auth.member m on m.user_id = u.id
         left join auth.organization o on o.id = m.organization_id
       where u.id = $1 or u.email = 'review@review.invalid' or o.id = $1`,
      [REVIEW],
    )
  ).rows;
const query = (search: Record<string, string> = {}) =>
  ({ searchParams: Promise.resolve(search) }) as never;
const shown = async (page: Promise<React.ReactNode>) =>
  renderToStaticMarkup(await page).replaceAll("&#x27;", "'");
/** Where a page sends someone instead of showing itself. */
const sentTo = (page: Promise<unknown>) =>
  page.then(
    () => "nowhere",
    (e) => e.digest,
  );
const LINK = "Sign in with a username and password";

test("without the setting there is no login and no reviewer", async () => {
  env.REVIEW_LOGIN = undefined;
  await forgetShop();
  for (const body of [pair, {}, { username: 1 }])
    expect((await login(body)).status).toBe(404);
  expect(await rows()).toEqual([]);
  expect(await tries()).toEqual([]);
  expect(await sentTo(ReviewPage(query()))).toBe(
    "NEXT_HTTP_ERROR_FALLBACK;404",
  );
  expect(await shown(SignIn(query()))).not.toContain(LINK);
});

test("the right pair opens a full sample shop as its admin", async () => {
  await forgetShop();
  const headers = await reviewer();
  expect(await requireMember(headers)).toEqual({
    userId: REVIEW,
    workspaceId: REVIEW,
    role: "admin",
  });
  expect(await orders()).toBe(1200);
  expect(await rows()).toEqual([
    {
      user_id: "review",
      name: "Reviewer",
      email: "review@review.invalid",
      guest: false,
      shop_id: "review",
      shop: "Review shop",
      role: "admin",
      ask_mail: false,
    },
  ]);
  // It gave the tries back.
  expect(await tries()).toEqual([]);
});

test("a wrong name and a wrong password get the same answer", async () => {
  for (const wrong of [
    { username, password: "wrong" },
    { username: "someone", password },
    { username: "", password: "" },
    { username: `${username} `, password },
  ])
    expect(await answer(await login(wrong))).toEqual(WRONG);
  expect(await tries()).toEqual([{ count: 4 }]);
});

test("what is no two strings of at most 200 is refused, and takes no place", async () => {
  for (const body of [
    {},
    null,
    [username, password],
    { username },
    { username, password: 1 },
    { username: [username], password },
    { username, password: "x".repeat(201) },
    { username: "x".repeat(201), password },
  ])
    expect((await login(body)).status, JSON.stringify(body)).toBe(400);
  expect(await tries()).toEqual([]);
  expect(
    await answer(await login({ username, password: "x".repeat(200) })),
  ).toEqual(WRONG);
});

test("after five wrong tries the right pair waits too, from any address", async () => {
  // The start of a stretch, or the five could fall into two.
  const stretch = 900_000;
  const start = Math.ceil(Date.now() / stretch) * stretch;
  vi.useFakeTimers({ toFake: ["Date"], now: start });
  for (let i = 0; i < 5; i++)
    expect(await answer(await login({ username, password: `${i}` }))).toEqual(
      WRONG,
    );
  const waits = [429, { code: "WAIT" }];
  expect(await answer(await login())).toEqual(waits);
  vi.setSystemTime(start + stretch - 1);
  expect(await answer(await login())).toEqual(waits);
  vi.setSystemTime(start + stretch);
  expect((await login()).status).toBe(200);
});

test("two at the same moment make one shop", async () => {
  await forgetShop();
  // With two connections ready the two really run side by side.
  await Promise.all([1, 2].map(() => authTransaction(async () => {})));
  const both = await Promise.all([reviewer(), reviewer()]);
  for (const headers of both)
    expect((await requireMember(headers)).workspaceId).toBe(REVIEW);
  expect(await rows()).toHaveLength(1);
  expect(await orders()).toBe(1200);
});

test("a deleted shop is there again at the next login", async () => {
  const before = await reviewer();
  const signIns = async () =>
    (
      await owner.query("select 1 from auth.session where user_id = $1", [
        REVIEW,
      ])
    ).rowCount;
  expect(await signIns()).toBeGreaterThan(0);
  expect(await leave(REVIEW, REVIEW)).toBe("left");
  expect(await rows()).toEqual([]);
  expect(await orders()).toBe(0);
  expect(await signIns()).toBe(0);
  await expect(requireMember(before)).rejects.toThrow("signed_out");
  expect((await requireMember(await reviewer(before))).role).toBe("admin");
  expect(await orders()).toBe(1200);
});

test("a shop that could not be filled does not stop the login", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(seedSampleShop).mockRejectedValueOnce(new Error("no connection"));
  const headers = await reviewer();
  expect((await requireMember(headers)).workspaceId).toBe(REVIEW);
  expect(log.mock.calls).toEqual([["sample shop: no connection"]]);
});

test("it takes the place of whoever was signed in there", async () => {
  const { headers } = await createWorkspace(await signIn(newEmail()), "Tarn");
  expect((await requireMember(await reviewer(headers))).userId).toBe(REVIEW);
});

test("another site cannot log anyone in", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const res = await auth.handler(
    new Request(`${env.BETTER_AUTH_URL}/api/auth/sign-in/review`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": newAddress(),
        origin: "https://evil.example",
      },
      body: JSON.stringify(pair),
    }),
  );
  expect(res.status).toBe(403);
  expect(res.headers.getSetCookie()).toEqual([]);
  expect(await tries()).toEqual([]);
});

test("taking the setting away signs them out", async () => {
  const headers = await reviewer();
  asking = headers;
  expect((await currentUser())?.id).toBe(REVIEW);
  env.REVIEW_LOGIN = undefined;
  await expect(requireMember(headers)).rejects.toThrow("signed_out");
  expect(await currentUser()).toBeUndefined();
  // The app sends them to sign-in, and sign-in does not send them back.
  expect(await sentTo(pageMember("/asks"))).toContain("/sign-in?next=%2Fasks");
  expect(await shown(SignIn(query({ next: "/asks" })))).toContain("Send link");
  // Nobody else is.
  const other = await signIn(newEmail());
  asking = other;
  expect(await currentUser()).toBeDefined();
});

test("only the guard reads a session", () => {
  const readers = readdirSync("src", { recursive: true, encoding: "utf8" })
    .filter((f) => /\.tsx?$/.test(f))
    .map((f) => join("src", f).replaceAll("\\", "/"))
    .filter((f) =>
      /api\.getSession|\.getSession\(\{/.test(readFileSync(f, "utf8")),
    );
  expect(readers).toEqual(["src/auth/guard.ts"]);
});

describe("no second way in", () => {
  /** Calls the library over the web, with this cookie. */
  const web = async (
    method: "GET" | "POST",
    path: string,
    headers: Headers,
  ) => {
    const h = new Headers(headers);
    h.set("origin", env.BETTER_AUTH_URL);
    h.set("x-forwarded-for", newAddress());
    h.set("content-type", "application/json");
    const res = await auth.handler(
      new Request(`${env.BETTER_AUTH_URL}/api/auth${path}`, {
        method,
        headers: h,
        body:
          method === "GET"
            ? undefined
            : JSON.stringify({ name: "Mine", slug: "mine", email: newEmail() }),
      }),
    );
    return answer(res);
  };

  test("a reviewer can add no passkey and invite nobody", async () => {
    const headers = await reviewer();
    const refused = [403, { code: "REVIEW" }];
    const calls = [
      ["GET", "/passkey/generate-register-options"],
      ["POST", "/passkey/verify-registration"],
      ["POST", "/organization/create"],
      ["POST", "/update-user"],
    ] as const;
    for (const [method, path] of calls)
      expect([path, await web(method, path, headers)]).toEqual([path, refused]);
    // Off for everyone, from outside. Behind that the rule holds as well.
    const invite = "/organization/invite-member";
    expect((await web("POST", invite, headers))[0]).toBe(404);
    await expect(
      auth.api.createInvitation({
        headers,
        body: { email: newEmail(), role: "viewer" },
      }),
    ).rejects.toMatchObject({ statusCode: 403, body: { code: "REVIEW" } });
    // Nor once the login is gone, with the cookie still there.
    env.REVIEW_LOGIN = undefined;
    for (const [method, path] of calls)
      expect([path, await web(method, path, headers)]).toEqual([path, refused]);
    // They can always sign out.
    expect((await web("POST", "/sign-out", headers))[0]).toBe(200);
    expect(await (await getSession(headers)).json()).toBeNull();
  });

  describe("by mail", () => {
    // The app a second time, as it is where Resend sends its mail.
    let live: typeof post;
    beforeAll(async () => {
      vi.stubEnv("MAIL_TRANSPORT", "resend");
      vi.stubEnv("RESEND_API_KEY", "re_test");
      vi.stubEnv("MAIL_FROM", "hello@example.com");
      vi.resetModules();
      live = (await import("./helpers/auth")).post;
      vi.unstubAllEnvs();
    });

    test("nobody can get a sign-in link for the reviewer", async () => {
      await reviewer();
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const resend = vi.fn(async () => Response.json({ id: "1" }));
      vi.stubGlobal("fetch", resend);
      const mails = async () =>
        (
          await owner.query(
            "select count from auth.rate_limit where key like 'mail:%' or key like 'link:%'",
          )
        ).rows;
      const before = await mails();
      const ask = async (email: string) => {
        const res = await live("/sign-in/magic-link", {
          email,
          callbackURL: "/asks",
        });
        await Promise.all(later.splice(0));
        return answer(res);
      };
      const stranger = await ask(newEmail());
      expect(stranger).toEqual([200, { status: true }]);
      expect(log).not.toHaveBeenCalled();
      for (const email of ["review@review.invalid", "Review@REVIEW.Invalid"])
        expect(await ask(email)).toEqual(stranger);
      expect(resend).not.toHaveBeenCalled();
      vi.unstubAllGlobals();
      // They have an account, so it came as far as the mail.
      expect(log.mock.calls).toEqual(
        Array(2).fill(["sign-in link: mail was not accepted: no such address"]),
      );
      expect(await mails()).toEqual(before);
    });
  });
});

test("neither the name nor the password typed reaches a log", async () => {
  const lines: unknown[] = [];
  for (const level of ["log", "info", "warn", "error", "debug"] as const)
    vi.spyOn(console, level).mockImplementation((...args) => {
      lines.push(...args.map((a) => inspect(a, { depth: 9 })));
    });
  const [name, word] = ["typed-name", "typed-word"];
  await login({ username: name, password: word });
  await login({ username: name, password: word.repeat(30) });
  // The form never sends such a one.
  const broken = await auth.handler(
    new Request(`${env.BETTER_AUTH_URL}/api/auth/sign-in/review`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-forwarded-for": newAddress(),
        origin: env.BETTER_AUTH_URL,
      },
      body: `{"username":"${name}","password":${word}}`,
    }),
  );
  expect(broken.status).toBe(400);
  // And when the database is gone, which does reach it.
  const { internalAdapter } = await auth.$context;
  vi.spyOn(internalAdapter, "createSession").mockRejectedValueOnce(
    new Error("connection lost"),
  );
  expect((await login()).status).toBe(500);
  const log = lines.join("\n");
  expect(log).toContain("connection lost");
  for (const typed of [name, word, username, password])
    expect(log).not.toContain(typed);
});

describe("the pages", () => {
  test("the form stands on a page that no search engine is told of", async () => {
    expect(metadata.robots).toEqual({ index: false });
    expect(JSON.stringify(robots())).not.toContain("review");
    const page = await shown(ReviewPage(query({ next: "/plan" })));
    expect(page).toContain(`>${LINK}</h1>`);
    // Also for someone who is signed in: they may have to do it once more.
    asking = await reviewer();
    expect(await shown(ReviewPage(query()))).toContain(`>${LINK}</h1>`);
  });

  test("its other ways lead to a sign-in once more, not into the app", async () => {
    const other = async (search?: Record<string, string>) =>
      (await shown(ReviewPage(query(search)))).match(
        /href="([^"]+)"[^>]*>Other ways to sign in</,
      )?.[1];
    expect(await other()).toBe("/sign-in?next=%2Fasks&amp;again=1");
    expect(await other({ next: "/plan" })).toBe(
      "/sign-in?next=%2Fplan&amp;again=1",
    );
    const there = query({ next: "/plan", again: "1" });
    // For a stranger it is the page it always is.
    expect(await shown(SignIn(there))).toContain("Open a guest shop");
    // Someone who signed in more than a day ago stays there to do it once more.
    asking = await reviewer();
    await owner.query(
      "update auth.session set created_at = $2 where user_id = $1",
      [REVIEW, new Date(Date.now() - 25 * 3_600_000)],
    );
    expect(await shown(SignIn(there))).toContain("Send link");
  });

  test("the sign-in page leads there, and keeps where they were going", async () => {
    const link = async (search?: Record<string, string>) =>
      (await shown(SignIn(query(search)))).match(
        new RegExp(`href="([^"]+)"[^>]*>${LINK}<`),
      )?.[1];
    expect(await link()).toBe("/review");
    expect(await link({ next: "/plan" })).toBe("/review?next=%2Fplan");
    // Never to another site.
    expect(await link({ next: "//evil.example" })).toBe("/review");
    // Also for one who signed in more than a day ago.
    asking = await reviewer();
    await owner.query(
      "update auth.session set created_at = $2 where user_id = $1",
      [REVIEW, new Date(Date.now() - 25 * 3_600_000)],
    );
    expect(await link({ next: "/account", again: "1" })).toBe(
      "/review?next=%2Faccount",
    );
  });

  test("the privacy page says who shares that shop, and what becomes of it", () => {
    const page = renderToStaticMarkup(createElement(Privacy));
    expect(page.replaceAll("\u2019", "'")).toContain(
      "While Razorpay looks at the site, its reviewers share one username, one password and one shop. Each sign-in records the IP address and the browser's name. Afterwards that shop is deleted, and these records with it.",
    );
  });

  test("the Account page offers a reviewer no passkey and no mail", async () => {
    asking = await reviewer();
    const page = await shown(Account());
    for (const said of ["Review shop", "Sign out", "Delete everything"])
      expect(page).toContain(said);
    for (const none of ["Passkey", "passkey", "Email", "review.invalid"])
      expect(page).not.toContain(none);
  });
});

test("the script makes a pair that the login takes, and keeps nothing", async () => {
  const run = () =>
    new Promise<string>((done, fail) =>
      execFile(process.execPath, ["scripts/review-login.mjs"], (e, out) =>
        e ? fail(e) : done(out),
      ),
    );
  const read = (out: string) => ({
    name: out.match(/^Username: (\S+)$/m)?.[1],
    word: out.match(/^Password: ([\w-]{24})$/m)?.[1] ?? "",
    line: out.match(/^REVIEW_LOGIN=([0-9a-f]{64})$/m)?.[1],
  });
  const [one, two] = [read(await run()), read(await run())];
  expect(one.name).toBe(username);
  expect(one.word).toHaveLength(24);
  // Never shown, also when this fails.
  expect(one.word === two.word).toBe(false);
  env.REVIEW_LOGIN = one.line;
  const right = await login({ username, password: one.word });
  expect(right.status).toBe(200);
  const other = await login({ username, password: two.word });
  expect(other.status).toBe(401);
  // It has nothing that could write to a file or send something away.
  const code = readFileSync("scripts/review-login.mjs", "utf8");
  expect(code.match(/^import .*$/gm)).toEqual([
    'import { createHash, randomBytes } from "node:crypto";',
  ]);
  expect(code).not.toMatch(/import\(|require|process|fetch|WebSocket/);
});
