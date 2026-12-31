import { expect, test } from "vitest";
import { env, loadEnv, paymentsAre } from "@/lib/env";
import { shopifyAt } from "@/shopify/calls";
import { LIVE_KEY, liveKeys } from "./helpers/live-keys";

const ok = {
  DATABASE_URL: "postgres://a",
  AUTH_DATABASE_URL: "postgres://b",
  BETTER_AUTH_SECRET: "x".repeat(32),
  BETTER_AUTH_URL: "http://localhost:3000",
  MAIL_TRANSPORT: "file",
  MAIL_FILE: ".local/outbox.jsonl",
};
/** All that production needs. */
const live = {
  ...ok,
  VERCEL_ENV: "production",
  BETTER_AUTH_URL: "https://shepley.example",
  MAIL_TRANSPORT: "resend",
  RESEND_API_KEY: "re_test",
  MAIL_FROM: "hello@example.com",
  CONTACT_NAME: "Example Traders",
  CONTACT_EMAIL: "hello@shepley.example",
  CONTACT_PHONE: "+91 00000 00000",
  CONTACT_ADDRESS: "1 Example Street, Example Town",
};

test("accepts a complete development environment", () =>
  expect(loadEnv(ok).MAIL_TRANSPORT).toBe("file"));

test("refuses file mail in production", () =>
  expect(() => loadEnv({ ...ok, VERCEL_ENV: "production" })).toThrow(
    /MAIL_TRANSPORT/,
  ));

test("refuses an http address in production", () => {
  const http = { ...live, BETTER_AUTH_URL: "http://shepley.example" };
  expect(() => loadEnv(http)).toThrow(/BETTER_AUTH_URL/);
  expect(loadEnv(live).BETTER_AUTH_URL).toBe("https://shepley.example");
});

test("production needs the public details, all four", () => {
  for (const name of [
    "CONTACT_NAME",
    "CONTACT_EMAIL",
    "CONTACT_PHONE",
    "CONTACT_ADDRESS",
  ])
    expect(() => loadEnv({ ...live, [name]: "" })).toThrow(new RegExp(name));
  // Only spaces would stand on the page as nothing.
  expect(() => loadEnv({ ...live, CONTACT_PHONE: "  " })).toThrow(
    /CONTACT_PHONE: needed/,
  );
  expect(loadEnv({ ...ok, CONTACT_NAME: " " }).CONTACT_NAME).toBeUndefined();
  expect(loadEnv(ok).CONTACT_NAME).toBeUndefined();
});

test("the public mailbox belongs to the site's own address", () => {
  for (const other of [
    "someone@mail.example",
    "hello@notshepley.example",
    "hello@epley.example",
    "hello@app.shepley.example",
    "someone@mail.example, hello@shepley.example",
    "shepley.example",
  ]) {
    const run = () => loadEnv({ ...live, CONTACT_EMAIL: other });
    expect(run, other).toThrow(/CONTACT_EMAIL: /);
    // It may be a private one, and an error ends up in a log.
    expect(run).not.toThrow(other);
  }
  // Capitals make no other host.
  for (const CONTACT_EMAIL of [
    "hello@shepley.example",
    "Hello@Shepley.Example",
  ])
    expect(loadEnv({ ...live, CONTACT_EMAIL }).CONTACT_EMAIL).toBe(
      CONTACT_EMAIL,
    );
  const below = { ...live, BETTER_AUTH_URL: "https://app.shepley.example" };
  expect(loadEnv(below).CONTACT_EMAIL).toBe("hello@shepley.example");
  // An address that is none is told as that, and stops nothing here.
  expect(() => loadEnv({ ...live, BETTER_AUTH_URL: "none" })).toThrow(
    /BETTER_AUTH_URL: /,
  );
});

test("file mail needs a file", () =>
  expect(() => loadEnv({ ...ok, MAIL_FILE: undefined })).toThrow(/MAIL_FILE/));

test("resend needs a key and a sender", () => {
  const run = () => loadEnv({ ...ok, MAIL_TRANSPORT: "resend" });
  expect(run).toThrow(/RESEND_API_KEY/);
  expect(run).toThrow(/MAIL_FROM/);
});

test("production sends no mail from the address that reaches only its owner", () => {
  for (const MAIL_FROM of [
    "onboarding@resend.dev",
    "Shepley <onboarding@resend.dev>",
    "Shepley <Onboarding@Resend.DEV> ",
  ]) {
    const run = () => loadEnv({ ...live, MAIL_FROM });
    expect(run, MAIL_FROM).toThrow(
      "MAIL_FROM: must not be Resend's shared address, which reaches only its owner",
    );
    expect(run).not.toThrow(/onboarding/i);
    // To try it out it will do.
    expect(
      loadEnv({ ...live, MAIL_FROM, VERCEL_ENV: "preview" }),
    ).toBeDefined();
  }
  for (const MAIL_FROM of [
    "hello@shepley.example",
    "Shepley <links@send.shepley.example>",
    "hello@notresend.dev",
    "hello@resend.dev.example",
    '"a@resend.dev" <hello@shepley.example>',
  ])
    expect(loadEnv({ ...live, MAIL_FROM }).MAIL_FROM).toBe(MAIL_FROM);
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

const keys = {
  RAZORPAY_KEY_ID: "rzp_test_MadeUp",
  RAZORPAY_KEY_SECRET: "made-up-secret",
};
test("on Vercel no model works while payments are a test, on a computer it may", () => {
  const on = { ...live, LIVE_MODEL: "on" };
  for (const VERCEL_ENV of ["production", "preview"])
    expect(() => loadEnv({ ...on, ...keys, VERCEL_ENV })).toThrow(
      "LIVE_MODEL: must be off while payments are a test",
    );
  expect(loadEnv({ ...live, ...keys }).LIVE_MODEL).toBe("off");
  // Without a key nobody can pay, so nobody gets one: tests/who.test.ts.
  expect(loadEnv(on).LIVE_MODEL).toBe("on");
  // `vercel dev` runs on a computer.
  for (const VERCEL_ENV of [undefined, "development"])
    expect(
      loadEnv({ ...ok, ...keys, LIVE_MODEL: "on", VERCEL_ENV }).LIVE_MODEL,
    ).toBe("on");
});
const plan = {
  RAZORPAY_WEBHOOK_SECRET: "w".repeat(32),
  RAZORPAY_TEAM_PLAN: "plan_MadeUp",
};
const messageOf = (more: Record<string, string | undefined>, base = ok) => {
  try {
    loadEnv({ ...base, ...more });
  } catch (error) {
    return (error as Error).message;
  }
  return "accepted";
};

test("Razorpay may be left out, have its two keys, or have all four", () => {
  for (const more of [{}, keys, { ...keys, ...plan }])
    expect(loadEnv({ ...ok, ...more })).toMatchObject(more);
});

test("an empty setting of Razorpay counts as not set", () => {
  const none = Object.fromEntries(
    Object.keys({ ...keys, ...plan, RAZORPAY_API: "" }).map((n) => [n, ""]),
  );
  expect(loadEnv({ ...ok, ...none }).RAZORPAY_KEY_ID).toBeUndefined();
  expect(loadEnv({ ...ok, ...none, ...keys })).toMatchObject(keys);
});

test("any other part of the four is refused with the names that are missing", () => {
  const all = { ...keys, ...plan };
  const names = Object.keys(all) as (keyof typeof all)[];
  // Every choice of the four but none, the two keys, and all.
  for (let bits = 1; bits < 15; bits++) {
    const set = names.filter((_, i) => bits & (1 << i));
    if (bits === 3) continue;
    const message = messageOf(
      Object.fromEntries(set.map((name) => [name, all[name]])),
    );
    const needed = set.some((name) => name in plan) ? names : names.slice(0, 2);
    for (const name of names)
      expect(message.includes(`${name}: `), `${name}, with ${set}`).toBe(
        needed.includes(name) && !set.includes(name),
      );
    for (const value of Object.values(all))
      expect(message).not.toContain(value);
  }
});

const liveFour = { ...keys, ...plan, RAZORPAY_KEY_ID: LIVE_KEY };

test("a live key of Razorpay is refused everywhere but on the live site, and not printed", () => {
  // Each with all that the live site has, so that only this can be wrong.
  for (const base of [ok, live])
    for (const VERCEL_ENV of [
      undefined,
      "",
      "preview",
      "development",
      "Production",
      "production ",
    ]) {
      const message = messageOf({ ...liveFour, VERCEL_ENV }, base);
      expect(message, VERCEL_ENV).toBe(
        "Environment is not valid.\nRAZORPAY_KEY_ID: a live key is for the live site alone",
      );
    }
});

test("a key of Razorpay that is neither of the test nor live is refused, and not printed", () => {
  for (const base of [ok, live])
    for (const id of [
      "MadeUp",
      " rzp_test_MadeUp",
      ` ${LIVE_KEY}`,
      LIVE_KEY.toUpperCase(),
    ]) {
      const message = messageOf({ ...liveFour, RAZORPAY_KEY_ID: id }, base);
      expect(message).toBe(
        "Environment is not valid.\nRAZORPAY_KEY_ID: must begin with rzp_test_, or with rzp_live_ on the live site",
      );
    }
});

test("the live site takes a live key with all four settings and not with fewer, and then the model too", () => {
  expect(loadEnv({ ...live, ...liveFour })).toMatchObject(liveFour);
  expect(loadEnv({ ...live, ...liveFour, LIVE_MODEL: "on" }).LIVE_MODEL).toBe(
    "on",
  );
  // As it is today.
  expect(loadEnv({ ...live, ...keys, ...plan })).toMatchObject(keys);
  for (const name of Object.keys(liveFour)) {
    const message = messageOf({ ...liveFour, [name]: "" }, live);
    expect(message).toMatch(
      new RegExp(
        `^Environment is not valid\\.\n${name}: needed with [A-Z_, and]+$`,
      ),
    );
  }
  // The pair alone, as the refund tests have it.
  const pair = messageOf({ ...keys, RAZORPAY_KEY_ID: LIVE_KEY }, live);
  expect(pair).toContain("RAZORPAY_WEBHOOK_SECRET: needed");
  expect(pair).toContain("RAZORPAY_TEAM_PLAN: needed");
  expect(pair).not.toMatch(/EXAMPLE|made-up/);
  expect(
    messageOf({ ...liveFour, RAZORPAY_API: "http://localhost:3101" }, live),
  ).toContain("RAZORPAY_API: must not be set on Vercel");
});

test("payments are real with a live key and with nothing else", () => {
  for (const id of [undefined, keys.RAZORPAY_KEY_ID]) {
    liveKeys();
    expect(paymentsAre()).toBe("live");
    env.RAZORPAY_KEY_ID = id;
    expect(paymentsAre()).toBe("test");
  }
});

test("a short webhook secret and a plan of another form are refused, and not printed", () => {
  const message = messageOf({
    ...keys,
    RAZORPAY_WEBHOOK_SECRET: "v".repeat(31),
    RAZORPAY_TEAM_PLAN: "sub_MadeUp",
  });
  expect(message).toMatch(/RAZORPAY_WEBHOOK_SECRET: /);
  expect(message).toMatch(/RAZORPAY_TEAM_PLAN: /);
  expect(message).not.toMatch(/vvv|MadeUp/);
});

const addresses = ["RAZORPAY_API", "SHOPIFY_API"];

test.each(
  addresses,
)("%s can only be replaced by one on this computer", (name) => {
  const local = { [name]: "http://localhost:3101" };
  expect(loadEnv({ ...ok, ...local })).toMatchObject(local);
  for (const other of [
    "https://api.razorpay.com",
    "https://example-store.myshopify.com",
    "https://localhost:3101",
    "http://localhost.example.com:3101",
    // Each of these begins like the right one and goes elsewhere.
    "http://localhost:3101@example.com",
    "http://localhost:@example.com",
    "http://localhost:3101/@example.com",
  ]) {
    const message = messageOf({ [name]: other });
    expect(message, other).toMatch(new RegExp(`${name}: `));
    expect(message).not.toContain(other);
  }
});

test.each(addresses)("%s is never replaced on Vercel", (name) => {
  for (const VERCEL_ENV of ["production", "preview", "development"])
    expect(messageOf({ [name]: "http://localhost:3101", VERCEL_ENV })).toMatch(
      new RegExp(`${name}: must not be set on Vercel`),
    );
});

const store = {
  SHOPIFY_APPS: JSON.stringify({
    "example-store.myshopify.com": { id: "made-up-id", secret: "made-up" },
    "other-store.myshopify.com": { id: "made-up-id-2", secret: "made-up-2" },
  }),
  SHOPIFY_TOKEN_KEY: "0123456789abcdefABCDEF0123456789".repeat(2),
};

test("Shopify may be left out, or has the apps and the key", () => {
  const { SHOPIFY_APPS, SHOPIFY_TOKEN_KEY } = loadEnv({ ...ok, ...store });
  expect(SHOPIFY_TOKEN_KEY).toBe(store.SHOPIFY_TOKEN_KEY);
  expect([...(SHOPIFY_APPS ?? [])]).toEqual(
    Object.entries(JSON.parse(store.SHOPIFY_APPS)),
  );
  const none = { SHOPIFY_APPS: "", SHOPIFY_TOKEN_KEY: " ", SHOPIFY_API: "" };
  for (const more of [{}, none])
    expect(loadEnv({ ...ok, ...more }).SHOPIFY_APPS).toBeUndefined();
  for (const [one, other] of [
    ["SHOPIFY_APPS", "SHOPIFY_TOKEN_KEY"],
    ["SHOPIFY_TOKEN_KEY", "SHOPIFY_APPS"],
  ] as const)
    expect(messageOf({ [one]: store[one] })).toMatch(
      new RegExp(`${other}: needed with ${one}$`),
    );
});

test("without the stand-in a store is at Shopify itself", () =>
  // Here and in no file that calls it: no test has this setting by itself.
  expect(shopifyAt("example-store.myshopify.com", "/oauth/authorize")).toBe(
    "https://example-store.myshopify.com/admin/oauth/authorize",
  ));

test("apps of another form stop the start, and nothing of them is printed", () => {
  const app = { id: "made-up-id", secret: "made-up" };
  const name = "example-store.myshopify.com";
  for (const other of [
    "made-up",
    "{",
    "[]",
    "null",
    '"made-up"',
    JSON.stringify([app]),
    JSON.stringify({ [name]: "made-up" }),
    JSON.stringify({ [name]: { id: "made-up-id" } }),
    JSON.stringify({ [name]: { ...app, secret: "" } }),
    JSON.stringify({ [name]: { ...app, secret: "made up" } }),
    JSON.stringify({ [name]: { ...app, id: 7 } }),
    JSON.stringify({ [name]: app, "Example-Store.myshopify.com": app }),
    ...[
      "example-store",
      "example-store.example",
      `https://${name}`,
      `example.com/${name}`,
      `${name}.example`,
      `${name}\n`,
      ".myshopify.com",
    ].map((address) => JSON.stringify({ [address]: app })),
  ]) {
    const message = messageOf({ ...store, SHOPIFY_APPS: other });
    expect(message, other).toContain(
      "SHOPIFY_APPS: must be JSON with the id and the secret of each store's app, by the store's address in small letters",
    );
    // One name, and nothing of what stands in it.
    expect(message.split("\n")).toHaveLength(2);
    expect(message).not.toMatch(/made|example/i);
  }
});

test("the key for the tokens is 64 hex digits, and is not printed", () => {
  const key = store.SHOPIFY_TOKEN_KEY;
  for (const other of [
    key.slice(1),
    `${key}0`,
    `${key}\n`,
    `x${key.slice(1)}`,
  ]) {
    const message = messageOf({ ...store, SHOPIFY_TOKEN_KEY: other });
    expect(message).toContain("SHOPIFY_TOKEN_KEY: must be 64 hex digits");
    expect(message).not.toContain("12345");
  }
});

test("the reviewers' login may be left out, and is 64 hex digits", () => {
  const hash = "0123456789abcdef".repeat(4);
  expect(loadEnv(ok).REVIEW_LOGIN).toBeUndefined();
  expect(loadEnv({ ...ok, REVIEW_LOGIN: "" }).REVIEW_LOGIN).toBeUndefined();
  // Production does not need it either.
  expect(loadEnv(live).REVIEW_LOGIN).toBeUndefined();
  expect(loadEnv({ ...live, REVIEW_LOGIN: hash }).REVIEW_LOGIN).toBe(hash);
  for (const other of [
    "made-up-password",
    hash.slice(1),
    `${hash}0`,
    `${hash}\n`,
    ` ${hash}`,
    `REVIEW_LOGIN=${hash}`,
    hash.replace("a", "g"),
  ]) {
    const message = messageOf({ REVIEW_LOGIN: other });
    expect(message, other).toMatch(/REVIEW_LOGIN: must be 64 hex digits/);
    // It may be the password itself, put in the wrong place.
    expect(message).not.toContain(other);
  }
});
