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

test("nothing but the sign-in sends mail, so a customer gets none", () => {
  const naming = (what: RegExp) =>
    globSync("src/**/*.{ts,tsx}")
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => what.test(readFileSync(file, "utf8")))
      .sort();
  expect(naming(/\bsendMail\b/)).toEqual([
    "src/auth/server.ts",
    "src/lib/mail.ts",
  ]);
  expect(naming(/(from|import\()\s*["']resend["']/)).toEqual([
    "src/lib/mail.ts",
  ]);
  // And that one sends nothing but the link.
  const signIn = readFileSync("src/auth/server.ts", "utf8");
  expect(signIn.match(/\bsendMail\(/g)).toHaveLength(1);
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
