import { expect, test } from "vitest";
import { loadEnv } from "@/lib/env";

const ok = {
  DATABASE_URL: "postgres://a",
  AUTH_DATABASE_URL: "postgres://b",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  MAIL_TRANSPORT: "file",
  MAIL_FILE: ".local/outbox.jsonl",
};

test("accepts a complete development environment", () =>
  expect(loadEnv(ok).MAIL_TRANSPORT).toBe("file"));

test("refuses file mail in production", () =>
  expect(() => loadEnv({ ...ok, VERCEL_ENV: "production" })).toThrow(
    /MAIL_TRANSPORT/,
  ));

test("refuses an http address in production", () => {
  const live = {
    ...ok,
    VERCEL_ENV: "production",
    MAIL_TRANSPORT: "resend",
    RESEND_API_KEY: "re_test",
    MAIL_FROM: "hello@example.com",
  };
  expect(() => loadEnv(live)).toThrow(/BETTER_AUTH_URL/);
  const https = { ...live, BETTER_AUTH_URL: "https://shepley.example" };
  expect(loadEnv(https).BETTER_AUTH_URL).toBe("https://shepley.example");
});

test("file mail needs a file", () =>
  expect(() => loadEnv({ ...ok, MAIL_FILE: undefined })).toThrow(/MAIL_FILE/));

test("resend needs a key and a sender", () => {
  const run = () => loadEnv({ ...ok, MAIL_TRANSPORT: "resend" });
  expect(run).toThrow(/RESEND_API_KEY/);
  expect(run).toThrow(/MAIL_FROM/);
});

test("error names the variable and never prints its value", () => {
  const run = () => loadEnv({ ...ok, BETTER_AUTH_SECRET: "short-secret" });
  expect(run).toThrow(/BETTER_AUTH_SECRET/);
  expect(run).not.toThrow(/short-secret/);
});

test("the owner URL never reaches the app", () =>
  expect(
    loadEnv({ ...ok, DATABASE_URL_OWNER: "postgres://owner" }),
  ).not.toHaveProperty("DATABASE_URL_OWNER"));

test("the model is off until someone turns it on", () => {
  expect(loadEnv(ok).LIVE_MODEL).toBe("off");
  expect(loadEnv({ ...ok, LIVE_MODEL: "on" }).LIVE_MODEL).toBe("on");
  // A word it does not know stops the app. It must not count as either.
  expect(() => loadEnv({ ...ok, LIVE_MODEL: "true" })).toThrow(/LIVE_MODEL/);
});
