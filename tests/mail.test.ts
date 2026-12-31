import { createHmac } from "node:crypto";
import { globSync, readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from "vitest";
import { owner } from "./helpers/db";

// There is no request here, so nobody is signed in.
vi.mock("@/auth/page", () => ({ currentUser: async () => null }));
// Counting takes a database over the internet. Only the tests about it do it.
const counted = vi.hoisted(() => ({ takePlaces: vi.fn() }));
vi.mock("@/lib/counted", () => counted);
const { takePlaces } =
  await vi.importActual<typeof import("@/lib/counted")>("@/lib/counted");

beforeEach(() => {
  counted.takePlaces.mockReset().mockResolvedValue(true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

test("a refused mail is an error, not a silent success", async () => {
  vi.stubEnv("MAIL_TRANSPORT", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("MAIL_FROM", "hello@example.com");
  vi.stubGlobal(
    "fetch",
    vi.fn(async () =>
      Response.json(
        { name: "validation_error", message: "domain not verified" },
        { status: 403 },
      ),
    ),
  );
  vi.resetModules();
  const { sendMail } = await import("@/lib/mail");
  await expect(
    sendMail({
      about: "case",
      to: "a@example.com",
      subject: "s",
      text: "t",
    }),
  ).rejects.toThrow(/validation_error/);
});

/** What `sendMail` does when Resend answers like this. */
async function answering(
  answer: (asked: RequestInit) => Promise<Response>,
  key?: string,
) {
  vi.stubEnv("MAIL_TRANSPORT", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("MAIL_FROM", "hello@example.com");
  const asked = vi.fn((_url: string, init: RequestInit) => answer(init));
  vi.stubGlobal("fetch", asked);
  vi.resetModules();
  const { sendMail, MailRefused } = await import("@/lib/mail");
  const outcome = await sendMail({
    about: "case",
    to: "a@example.com",
    subject: "s",
    text: "t",
    key,
  }).then(
    () => "sent",
    (e) => (e instanceof MailRefused ? "refused" : "try again"),
  );
  return { outcome, asked, init: asked.mock.calls[0]?.[1] };
}
const no = (status: number, body: unknown) => async () =>
  Response.json(body, { status });

test.each([
  ["rate_limit_exceeded", 429, "try again"],
  ["concurrent_idempotent_requests", 409, "try again"],
  ["application_error", 500, "try again"],
  ["internal_server_error", 500, "try again"],
  // The same mail went out before, with another body.
  ["invalid_idempotent_request", 409, "sent"],
  ["validation_error", 403, "refused"],
  ["daily_quota_exceeded", 429, "refused"],
  ["invalid_idempotency_key", 400, "refused"],
])("%s means: %s, %s", async (name, status, outcome) => {
  const answer = no(status, {
    name,
    message: "a@example.com",
    statusCode: status,
  });
  expect((await answering(answer, "k")).outcome).toBe(outcome);
});

test.each<[string, () => Promise<Response>]>([
  ["no answer", () => Promise.reject(new Error("lost"))],
  ["a broken answer", async () => new Response("<html>", { status: 502 })],
  ["an answer that is not Resend's", no(502, { message: "bad gateway" })],
  ["an empty answer", no(502, null)],
])("%s may be tried again", async (_name, answer) =>
  expect((await answering(answer, "k")).outcome).toBe("try again"));

test("the key goes to Resend beside the mail", async () => {
  const yes = async () => Response.json({ id: "1" });
  const keyed = await answering(yes, "ask-mail/a/b/first");
  expect(keyed.outcome).toBe("sent");
  expect(new Headers(keyed.init.headers).get("idempotency-key")).toBe(
    "ask-mail/a/b/first",
  );
  expect(JSON.parse(keyed.init.body as string)).toEqual({
    from: "hello@example.com",
    to: "a@example.com",
    subject: "s",
    text: "t",
  });
  const plain = await answering(yes);
  expect(new Headers(plain.init.headers).has("idempotency-key")).toBe(false);
});

test.each([
  ["a mail with a key", "k"],
  ["a mail without one, such as a sign-in link", undefined],
])("%s waits 10 seconds for its answer", async (_name, key) => {
  const timeout = vi
    .spyOn(AbortSignal, "timeout")
    .mockReturnValue(AbortSignal.abort());
  onTestFinished(() => timeout.mockRestore());
  const { outcome } = await answering(async ({ signal }) => {
    signal?.throwIfAborted();
    return Response.json({ id: "1" });
  }, key);
  expect(outcome).toBe("try again");
  expect(timeout.mock.calls).toEqual([[10_000]]);
});

test("Resend's own code logs nothing, also when it is told to", async () => {
  vi.stubEnv("RESEND_DEBUG", "true");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  await answering(
    no(403, { name: "validation_error", message: "a@example.com" }),
  );
  expect(log).not.toHaveBeenCalled();
  log.mockRestore();
});

describe("the mails of a day", () => {
  /**
   * What `sendMail` does on this day, with the real count and a Resend that
   * takes everything. The days are far ahead, so that the sign-in library,
   * which other test files run, does not clean their counts up.
   */
  async function on(day: string) {
    const now = new Date(`${day}T12:00:00Z`);
    vi.setSystemTime(now);
    counted.takePlaces.mockImplementation(takePlaces);
    vi.stubEnv("MAIL_TRANSPORT", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("MAIL_FROM", "hello@example.com");
    const asked = vi.fn(async () => Response.json({ id: "1" }));
    vi.stubGlobal("fetch", asked);
    vi.resetModules();
    const { sendMail, MailRefused } = await import("@/lib/mail");
    const send = (about: "link" | "case" | "store", to: string) =>
      sendMail({ about, to, subject: "s", text: "t" }).then(
        () => "sent",
        (e) => (e instanceof MailRefused ? "refused" : e),
      );
    const bucket = Math.floor(+now / 86_400_000);
    return {
      asked,
      link: (to: string) => send("link", to),
      aCase: () => send("case", "a@x.example"),
      aStore: () => send("store", "a@x.example"),
      /** As if this many had gone out already. */
      had: (count: number) =>
        owner.query("update auth.rate_limit set count = $2 where key = $1", [
          `mail:${bucket}`,
          count,
        ]),
      /** What is counted on this day, by its key without the day. */
      counts: async () => {
        const { rows } = await owner.query(
          "select key, count from auth.rate_limit where key like '%:' || $1::text",
          [bucket],
        );
        return Object.fromEntries(
          rows.map((r) => [r.key.slice(0, -`:${bucket}`.length), r.count]),
        );
      },
    };
  }

  test("mails about cases and stores stop at 70 together, and links go on to 100", async () => {
    const { asked, aCase, aStore, link, had, counts } = await on("2100-02-01");
    expect(await aCase()).toBe("sent");
    await had(69);
    expect(await aStore()).toBe("sent");
    expect(await aCase()).toBe("refused");
    expect(await aStore()).toBe("refused");
    expect(await link("a@x.example")).toBe("sent");
    await had(99);
    expect(await link("b@x.example")).toBe("sent");
    expect(await link("c@x.example")).toBe("refused");
    expect(await aCase()).toBe("refused");
    expect(asked).toHaveBeenCalledTimes(4);
    expect((await counts()).mail).toBe(100);
  });

  test("one address gets 10 links a day, however it is written", async () => {
    const { asked, link, counts } = await on("2100-02-02");
    const ten = Array.from({ length: 10 }, (_, i) =>
      link(i % 2 ? "a@x.example" : "A@X.example"),
    );
    expect(await Promise.all(ten)).toEqual(Array(10).fill("sent"));
    expect(await link("a@x.example")).toBe("refused");
    expect(await link("b@x.example")).toBe("sent");
    expect(asked).toHaveBeenCalledTimes(11);
    // The one that was refused took no place from the others.
    expect((await counts()).mail).toBe(11);
  });

  test("no address is stored to count it", async () => {
    const { aCase, link, counts } = await on("2100-02-03");
    await link("A@x.example");
    await aCase();
    // Without the secret nobody can try addresses until one fits.
    const code = createHmac("sha256", process.env.BETTER_AUTH_SECRET as string)
      .update("a@x.example")
      .digest("hex");
    expect(await counts()).toEqual({ mail: 2, [`link:${code}`]: 1 });
    const { rowCount } = await owner.query(
      "select from auth.rate_limit where key ilike '%x.example%'",
    );
    expect(rowCount).toBe(0);
  });

  test("an address that cannot exist gets nothing", async () => {
    const { asked, link, counts } = await on("2100-02-04");
    expect(await link("a@b.invalid")).toBe("refused");
    expect(await link("a@b.INVALID")).toBe("refused");
    expect(asked).not.toHaveBeenCalled();
    expect(await counts()).toEqual({});
  });

  test("a mail that fails keeps its place", async () => {
    const { asked, link, counts } = await on("2100-02-05");
    asked.mockRejectedValueOnce(new Error("lost"));
    expect(await link("a@x.example")).toBeInstanceOf(Error);
    expect((await counts()).mail).toBe(1);
  });
});

test("when nobody can count, nothing is sent, and it may be tried again", async () => {
  counted.takePlaces.mockRejectedValue(new Error("connection lost"));
  const { outcome, asked } = await answering(async () =>
    Response.json({ id: "1" }),
  );
  expect(outcome).toBe("try again");
  expect(asked).not.toHaveBeenCalled();
});

test("a mail that goes into a file is not counted", async () => {
  const { sendMail } = await import("@/lib/mail");
  await sendMail({
    about: "link",
    to: "file@example.com",
    subject: "s",
    text: "t",
  });
  expect(counted.takePlaces).not.toHaveBeenCalled();
});

test("only the sign-in, the asks and a lost store send mail, so a customer gets none", () => {
  const naming = (what: RegExp) =>
    globSync("src/**/*.{ts,tsx}")
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => what.test(readFileSync(file, "utf8")))
      .sort();
  expect(naming(/\bsendMail\b/)).toEqual([
    "src/asks/mail.ts",
    "src/auth/link-mail.ts",
    "src/lib/mail.ts",
    "src/shopify/lost.ts",
  ]);
  expect(naming(/(from|import\()\s*["']resend["']/)).toEqual([
    "src/lib/mail.ts",
  ]);
  // The sign-in sends nothing but the link.
  const signIn = readFileSync("src/auth/link-mail.ts", "utf8");
  expect(signIn.match(/\bsendMail\(/g)).toHaveLength(1);
  expect(signIn).toContain('about: "link"');
  // The others write in one place each, and never read a customer or their
  // address. That they reach only members is in tests/ask-mail.test.ts and
  // tests/lost-mail.test.ts.
  for (const [file, about] of [
    ["src/asks/mail.ts", "case"],
    ["src/shopify/lost.ts", "store"],
  ]) {
    const text = readFileSync(file, "utf8");
    expect(text.match(/\bsendMail\(/g)).toHaveLength(1);
    expect(text).toContain(`about: "${about}"`);
    expect(text).not.toMatch(/shopCustomers|fromEmail|customerId/);
  }
});

test("the sign-in screen says who gets a link", async () => {
  const { default: SignIn } = await import("../src/app/(auth)/sign-in/page");
  const { SignInForm } = await import("../src/app/(auth)/sign-in/sign-in-form");
  const words = (page: ReactElement) =>
    renderToStaticMarkup(page).replaceAll("&#x27;", "'");
  const whoGetsOne =
    "For people who are invited or have an account. Everyone else can open a guest shop below.";
  const once = "We'll send a link that signs you in.";

  const first = words(
    await SignIn({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    }),
  );
  expect(first).toContain(`${whoGetsOne}</p>`);
  expect(first).not.toContain(once);
  expect(first).toContain("Open a guest shop");

  // Whoever is asked to sign in once more has an account.
  const again = words(
    createElement(SignInForm, {
      next: "/limits",
      again: true,
      guest: false,
      linkFailed: false,
      writeTo: "hello@example.com",
    }),
  );
  expect(again).toContain(`${once}</p>`);
  expect(again).not.toContain("guest shop");
});
