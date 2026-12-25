import { globSync, readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, test, vi } from "vitest";

// There is no request here, so nobody is signed in.
vi.mock("@/auth/page", () => ({ currentUser: async () => null }));

afterEach(() => {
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
    sendMail({ to: "a@example.com", subject: "s", text: "t" }),
  ).rejects.toThrow(/validation_error/);
});

/** What `sendMail` does when Resend answers like this. */
async function answering(answer: () => Promise<Response>, key?: string) {
  vi.stubEnv("MAIL_TRANSPORT", "resend");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  vi.stubEnv("MAIL_FROM", "hello@example.com");
  const asked = vi.fn((_url: string, _init: RequestInit) => answer());
  vi.stubGlobal("fetch", asked);
  vi.resetModules();
  const { sendMail, MailRefused } = await import("@/lib/mail");
  const outcome = await sendMail({
    to: "a@example.com",
    subject: "s",
    text: "t",
    key,
  }).then(
    () => "sent",
    (e) => (e instanceof MailRefused ? "refused" : "try again"),
  );
  return { outcome, init: asked.mock.calls[0][1] };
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

test("the key goes to Resend beside the mail, and only a mail with one is cut short", async () => {
  const yes = async () => Response.json({ id: "1" });
  const keyed = await answering(yes, "ask-mail/a/b/first");
  expect(keyed.outcome).toBe("sent");
  expect(new Headers(keyed.init.headers).get("idempotency-key")).toBe(
    "ask-mail/a/b/first",
  );
  expect(keyed.init.signal).toBeInstanceOf(AbortSignal);
  expect(JSON.parse(keyed.init.body as string)).toEqual({
    from: "hello@example.com",
    to: "a@example.com",
    subject: "s",
    text: "t",
  });
  const plain = await answering(yes);
  expect(new Headers(plain.init.headers).has("idempotency-key")).toBe(false);
  expect(plain.init.signal).toBeUndefined();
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

test("only the sign-in and the asks send mail, so a customer gets none", () => {
  const naming = (what: RegExp) =>
    globSync("src/**/*.{ts,tsx}")
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => what.test(readFileSync(file, "utf8")))
      .sort();
  expect(naming(/\bsendMail\b/)).toEqual([
    "src/asks/mail.ts",
    "src/auth/server.ts",
    "src/lib/mail.ts",
  ]);
  expect(naming(/(from|import\()\s*["']resend["']/)).toEqual([
    "src/lib/mail.ts",
  ]);
  // The sign-in sends nothing but the link.
  const signIn = readFileSync("src/auth/server.ts", "utf8");
  expect(signIn.match(/\bsendMail\(/g)).toHaveLength(1);
  // The other writes in one place, and never reads a customer or their address.
  // That it reaches only members is in tests/ask-mail.test.ts.
  const asks = readFileSync("src/asks/mail.ts", "utf8");
  expect(asks.match(/\bsendMail\(/g)).toHaveLength(1);
  expect(asks).not.toMatch(/shopCustomers|fromEmail|customerId/);
});

test("only mail from Resend's shared address reaches nobody but the owner", async () => {
  const { onlyReachesOwner } = await import("@/lib/mail");
  const from = (MAIL_FROM?: string) =>
    onlyReachesOwner({ MAIL_TRANSPORT: "resend", MAIL_FROM });
  expect(from("onboarding@resend.dev")).toBe(true);
  expect(from("Shepley <onboarding@resend.dev>")).toBe(true);
  expect(from("Shepley <Onboarding@Resend.dev> ")).toBe(true);
  expect(from("Shepley <hello@example.com>")).toBe(false);
  expect(from("resend.dev <hello@example.com>")).toBe(false);
  expect(from("hello@notresend.dev")).toBe(false);
  expect(from()).toBe(false);
  // Mail that goes into a file is not sent by Resend, whatever the address.
  expect(
    onlyReachesOwner({
      MAIL_TRANSPORT: "file",
      MAIL_FROM: "onboarding@resend.dev",
    }),
  ).toBe(false);
});

test("the sign-in screen says who its links reach, and not the address", async () => {
  const shown = async (from: string) => {
    vi.stubEnv("MAIL_TRANSPORT", "resend");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("MAIL_FROM", from);
    vi.resetModules();
    const { default: SignIn } = await import("../src/app/(auth)/sign-in/page");
    const page = await SignIn({
      params: Promise.resolve({}),
      searchParams: Promise.resolve({}),
    });
    return renderToStaticMarkup(page).replaceAll("&#x27;", "'");
  };
  const ownerOnly =
    "For now these links only reach the owner of this site. Everyone else can open a guest shop below.";
  const usual = "We'll send a link that signs you in.";

  const shared = await shown("Shepley <onboarding@resend.dev>");
  expect(shared).toContain(ownerOnly);
  expect(shared).not.toContain(usual);
  expect(shared).toContain("Send link");
  expect(shared).toContain("Open a guest shop");
  expect(shared).not.toContain("resend.dev");

  const own = await shown("hello@example.com");
  expect(own).toContain(usual);
  expect(own).not.toContain(ownerOnly);
});
