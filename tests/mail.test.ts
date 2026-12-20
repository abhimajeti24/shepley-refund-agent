import { afterEach, expect, test, vi } from "vitest";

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
