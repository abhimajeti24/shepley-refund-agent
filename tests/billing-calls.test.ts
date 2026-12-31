import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { inspect } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { plans } from "@/billing/plans";
import { BillingDown, billing, billingWith, Refused } from "@/billing/razorpay";
// Two forms, as the test account answers: creating and cancelling with the
// plan, reading with the plan's id alone.
import recorded from "./fixtures/razorpay-subscription.json";
import { LIVE_KEY } from "./helpers/live-keys";

const { plan } = recorded.created;

const settings = {
  RAZORPAY_KEY_ID: "rzp_test_MadeUp",
  RAZORPAY_KEY_SECRET: "made-up-secret",
  RAZORPAY_WEBHOOK_SECRET: "w".repeat(32),
  RAZORPAY_TEAM_PLAN: "plan_MadeUp",
};
const team = billingWith(settings);

type Asked = {
  url: string;
  method?: string;
  body: unknown;
  headers: Record<string, string>;
};
/** Razorpay giving these answers one after another, and what it was asked. */
const answering = (...answers: (() => Response)[]) => {
  const asked: Asked[] = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    asked.push({
      url,
      method: init.method,
      body: init.body ? JSON.parse(init.body as string) : undefined,
      headers: init.headers as Record<string, string>,
    });
    const next = answers.shift();
    if (!next) throw new Error("asked once too often");
    return next();
  });
  return asked;
};
/** What creating and cancelling answer. */
const says =
  (more: object = {}) =>
  () =>
    Response.json({ ...recorded.created, ...more });
/** What reading answers. */
const reads =
  (more: object = {}) =>
  () =>
    Response.json({ ...recorded.read, ...more });
// What Razorpay says when it refuses, with something nobody may read in a log.
const refuses = () =>
  Response.json(
    { error: { code: "BAD_REQUEST_ERROR", description: "Test Person" } },
    { status: 400 },
  );
/** The error of a call. Everything it holds, as a log would print it, is clean. */
const errorOf = async (call: Promise<unknown>) => {
  const error = await call.then(
    () => null,
    (e) => e,
  );
  expect(error).toBeInstanceOf(Error);
  const printed = inspect(error, { depth: 9 });
  for (const secret of [
    ...Object.values(settings),
    "Test",
    "rzp_live_",
    Buffer.from("rzp_test_MadeUp:made-up-secret").toString("base64"),
  ])
    expect(printed).not.toContain(secret);
  return error as Error;
};
const api = "https://api.razorpay.com/v1";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the two plans", () =>
  expect(plans).toEqual({
    sandbox: { name: "Sandbox", cases: 50, paise: 0 },
    team: { name: "Team", cases: 250, paise: 399_900 },
  }));

describe("which settings are enough", () => {
  test("all four", () => expect(team.ready).toBe(true));

  test("the two keys alone, as on a computer that only tests refunds, are not", async () => {
    const asked = answering();
    const { RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET } = settings;
    const two = billingWith({ RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET });
    expect(two.ready).toBe(false);
    const { message } = await errorOf(two.create());
    expect(message).toBe("Razorpay is not set up");
    expect(asked).toEqual([]);
  });

  test("none, as in every test: nothing can reach Razorpay", async () => {
    const asked = answering();
    expect(billing.ready).toBe(false);
    await errorOf(billing.read("sub_MadeUp"));
    expect(asked).toEqual([]);
  });

  // These settings never went through `loadEnv`, which refuses them too.
  test.each([
    [LIVE_KEY, undefined],
    [LIVE_KEY, "preview"],
    [LIVE_KEY, "development"],
    ["MadeUp", "production"],
    [` ${LIVE_KEY}`, "production"],
  ])("the key %s where VERCEL_ENV is %s: refused before anything is sent", async (RAZORPAY_KEY_ID, VERCEL_ENV) => {
    const asked = answering();
    const live = billingWith({ ...settings, RAZORPAY_KEY_ID, VERCEL_ENV });
    for (const call of [
      live.create(),
      live.read("sub_MadeUp"),
      live.cancel("sub_MadeUp", "now"),
    ])
      expect((await errorOf(call)).message).toBe(
        "RAZORPAY_KEY_ID is not a key for this copy of Shepley",
      );
    expect(asked).toEqual([]);
  });

  test("on the live site a live key is used, and is in no error", async () => {
    // Nobody is at this address, and `fetch` is ours.
    const asked = answering(says(), reads(), refuses, refuses);
    const live = billingWith({
      ...settings,
      RAZORPAY_KEY_ID: LIVE_KEY,
      VERCEL_ENV: "production",
      RAZORPAY_API: "http://localhost:9",
    });
    expect((await live.create()).status).toBe("created");
    await live.read(recorded.read.id);
    const error = await errorOf(live.cancel(recorded.read.id, "now"));
    const basic = Buffer.from(`${LIVE_KEY}:made-up-secret`).toString("base64");
    expect(inspect(error, { depth: 9 })).not.toContain(basic);
    expect(asked).toHaveLength(4);
    for (const { url, headers } of asked) {
      expect(url).toMatch(/^http:\/\/localhost:9\/v1\/subscriptions/);
      expect(headers.authorization).toBe(`Basic ${basic}`);
    }
  });
});

describe("what is asked, and what is kept of the answer", () => {
  const created = {
    id: "sub_MadeUp",
    status: "created",
    currentEnd: null,
    url: "https://rzp.io/rzp/MadeUp",
    paise: 399_900,
  };
  const asRead = { ...created, paise: null };

  test("create asks for ten years of the plan and no mail", async () => {
    const asked = answering(says());
    expect(await team.create()).toEqual(created);
    expect(asked).toMatchObject([
      {
        url: `${api}/subscriptions`,
        method: "POST",
        headers: {
          authorization: `Basic ${Buffer.from("rzp_test_MadeUp:made-up-secret").toString("base64")}`,
        },
      },
    ]);
    expect(asked[0].body).toEqual({
      plan_id: "plan_MadeUp",
      total_count: 120,
      customer_notify: 0,
    });
  });

  test.for([
    "created",
    "authenticated",
    "active",
    "pending",
    "halted",
    "paused",
    "cancelled",
    "completed",
    "expired",
    "a word nobody knows",
  ])("read gives the state as it is: %s", async (status) => {
    const asked = answering(reads({ status, current_end: 1_800_748_800 }));
    expect(await team.read("sub_MadeUp")).toEqual({
      ...asRead,
      status,
      currentEnd: new Date("2027-01-24T00:00:00Z"),
    });
    expect(asked).toMatchObject([
      { url: `${api}/subscriptions/sub_MadeUp`, method: "GET" },
    ]);
  });

  test.for([
    ["in another currency", { item: { ...plan.item, currency: "USD" } }],
    ["by the week", { period: "weekly" }],
    ["every two months", { interval: 2 }],
    ["that does not say how often", { period: undefined }],
  ] as const)("a plan %s has no price a month in paise", async ([, more]) => {
    answering(says({ plan: { ...plan, ...more } }));
    expect(await team.create()).toEqual({ ...created, paise: null });
  });

  test("nothing about a person is kept", async () => {
    const person = {
      customer_id: "cust_MadeUp",
      customer_email: "someone@example.com",
      customer_contact: "+910000000000",
      payment_method: "card",
      notes: { note: "x" },
    };
    answering(says(person), reads(person));
    expect(await team.create()).toEqual(created);
    expect(await team.read("sub_MadeUp")).toEqual(asRead);
  });

  test("one that was paid and then cancelled keeps its end in the future", async () => {
    const end = Math.floor(Date.now() / 1000) + 30 * 86_400;
    answering(reads({ status: "cancelled", current_end: end }));
    expect(await team.read("sub_MadeUp")).toEqual({
      ...asRead,
      status: "cancelled",
      currentEnd: new Date(end * 1000),
    });
  });

  test.for([
    "",
    "sub_",
    "plan_MadeUp",
    "sub_x/../y",
    "sub_x?y",
    "sub_x\n",
    "..",
  ])("what is no id of a subscription is refused before it is asked: %j", async (id) => {
    const asked = answering();
    for (const call of [
      team.read(id),
      team.cancel(id, "now"),
      team.cancel(id, "at_end"),
    ]) {
      const error = await errorOf(call);
      expect(error.message).toBe("Not the id of a subscription");
      expect(error).not.toBeInstanceOf(Refused);
      expect(error).not.toBeInstanceOf(BillingDown);
    }
    expect(asked).toEqual([]);
  });

  test("another address on this computer takes every call", async () => {
    const asked = answering(says());
    const local = "http://localhost:3101";
    await billingWith({ ...settings, RAZORPAY_API: local }).create();
    expect(asked[0].url).toBe(`${local}/v1/subscriptions`);
  });
});

describe("the link to pay", () => {
  const local = "http://localhost:3101";
  test.for([
    "https://example.com/rzp/MadeUp",
    "http://rzp.io/rzp/MadeUp",
    "https://rzp.io.example.com/MadeUp",
    "https://rzp.io@example.com/MadeUp",
    "javascript:alert(1)",
    `${local}/pay/sub_MadeUp`,
    "",
  ])("is refused at another host: %s", async (short_url) => {
    answering(says({ short_url }));
    const error = await errorOf(team.create());
    expect(error).toBeInstanceOf(BillingDown);
    expect(error.message).toBe("Razorpay sent a link to another host");
  });

  test("may be the stand-in's in the browser tests, and no other", async () => {
    const browser = billingWith({ ...settings, RAZORPAY_API: local });
    answering(
      says({ short_url: `${local}/pay/sub_MadeUp` }),
      says({ short_url: `${local}0/pay/sub_MadeUp` }),
    );
    expect((await browser.create()).url).toBe(`${local}/pay/sub_MadeUp`);
    expect(await errorOf(browser.create())).toBeInstanceOf(BillingDown);
  });
});

describe("cancelling", () => {
  test.for([
    ["now", 0, "cancelled"],
    ["at_end", 1, "active"],
  ] as const)("%s", async ([when, cancel_at_cycle_end, status]) => {
    const asked = answering(says({ status }));
    expect((await team.cancel("sub_MadeUp", when)).status).toBe(status);
    expect(asked).toMatchObject([
      { url: `${api}/subscriptions/sub_MadeUp/cancel`, method: "POST" },
    ]);
    expect(asked[0].body).toEqual({ cancel_at_cycle_end });
  });

  test.for([
    "cancelled",
    "completed",
    "expired",
  ])("one that has ended already gives its state: %s", async (status) => {
    const asked = answering(refuses, reads({ status }));
    expect(await team.cancel("sub_MadeUp", "now")).toMatchObject({
      status,
      paise: null,
    });
    expect(asked.map(({ method }) => method)).toEqual(["POST", "GET"]);
  });

  test("a refusal for one that goes on stays a refusal", async () => {
    answering(refuses, reads({ status: "active" }));
    const error = await errorOf(team.cancel("sub_MadeUp", "now"));
    expect(error).toBeInstanceOf(Refused);
    expect(error.message).toBe("Razorpay refused: 400");
  });

  test("a refusal, and then nobody can say what it is now", async () => {
    answering(refuses, () => new Response("Test Person", { status: 500 }));
    const error = await errorOf(team.cancel("sub_MadeUp", "now"));
    expect(error).toBeInstanceOf(BillingDown);
  });

  test("only a refusal makes it look at the state", async () => {
    for (const status of [401, 429, 500]) {
      const asked = answering(
        () => new Response("Test Person", { status }),
        reads({ status: "cancelled" }),
      );
      const error = await errorOf(team.cancel("sub_MadeUp", "now"));
      expect(error).toBeInstanceOf(BillingDown);
      expect(asked).toHaveLength(1);
    }
  });
});

describe("a no from Razorpay, and an answer that is none", () => {
  const calls = {
    create: () => team.create(),
    read: () => team.read("sub_MadeUp"),
    cancel: () => team.cancel("sub_MadeUp", "at_end"),
  };
  const names = Object.keys(calls) as (keyof typeof calls)[];

  test.for([400, 404])("%i is a no", async (status) => {
    const no = () => new Response("Test Person", { status });
    for (const name of names) {
      answering(no, no);
      const error = await errorOf(calls[name]());
      expect(error).toBeInstanceOf(Refused);
      expect(error).not.toBeInstanceOf(BillingDown);
      expect(error).toMatchObject({
        status,
        message: `Razorpay refused: ${status}`,
      });
    }
  });

  test.for([
    300, 302, 401, 403, 408, 409, 422, 429, 500, 502, 503,
  ])("%i is Razorpay being down", async (status) => {
    for (const name of names) {
      answering(() => new Response("Test Person", { status }));
      const error = await errorOf(calls[name]());
      expect(error).toBeInstanceOf(BillingDown);
      expect(error).not.toBeInstanceOf(Refused);
      expect(error.message).toBe(`Razorpay answered ${status}`);
    }
  });

  const form = "Razorpay sent an answer of another form";
  test.for([
    ["no JSON", () => new Response("Test Person"), "Razorpay sent no JSON"],
    [
      "nothing",
      () => new Response(null, { status: 204 }),
      "Razorpay sent no JSON",
    ],
    ["another form", () => Response.json({ id: "Test Person" }), form],
    ["a list", () => Response.json(["Test Person"]), form],
    ["a date in words", says({ current_end: "Test Person" }), form],
    ["no state", says({ status: undefined }), form],
    ["an id of something else", says({ id: "Test Person" }), form],
    ["a plan without its amount", says({ plan: { item: {} } }), form],
  ] as const)("%s is Razorpay being down", async ([, answer, message]) => {
    for (const name of names) {
      answering(answer);
      const error = await errorOf(calls[name]());
      expect(error).toBeInstanceOf(BillingDown);
      expect(error.message).toBe(message);
    }
  });

  test.for(
    names,
  )("%s: nothing in 8 seconds is Razorpay being down", async (name) => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() =>
        AbortSignal.abort(new DOMException("", "TimeoutError")),
      );
    vi.stubGlobal("fetch", async (_: string, { signal }: RequestInit) => {
      signal?.throwIfAborted();
      return says()();
    });
    const error = await errorOf(calls[name]());
    expect(error).toBeInstanceOf(BillingDown);
    expect(error.message).toBe("Razorpay did not answer in 8 seconds");
    expect(timeout.mock.calls).toEqual([[8_000]]);
  });

  test("the 8 seconds are for a whole call, also when it asks twice", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    answering(refuses, reads({ status: "cancelled" }));
    await team.cancel("sub_MadeUp", "now");
    expect(timeout).toHaveBeenCalledTimes(1);
  });

  test("no connection, and one that breaks off, are Razorpay being down", async () => {
    answering(
      () => {
        throw new TypeError("fetch failed");
      },
      () =>
        new Response(
          new ReadableStream({
            start: (c) => c.error(new TypeError("terminated")),
          }),
        ),
    );
    for (let i = 0; i < 2; i++) {
      const error = await errorOf(team.read("sub_x"));
      expect(error).toBeInstanceOf(BillingDown);
      expect(error.message).toBe("The connection to Razorpay failed");
    }
  });

  test("an answer that sends us elsewhere is not followed", async () => {
    // With the real fetch, against a server on this computer.
    const seen: string[] = [];
    const server = createServer((req, res) => {
      seen.push(`${req.method} ${req.url}`);
      if (req.url === "/elsewhere")
        res
          .setHeader("content-type", "application/json")
          .end(JSON.stringify(recorded.created));
      else res.writeHead(302, { location: "/elsewhere" }).end();
    });
    await new Promise<void>((ok) => server.listen(0, "localhost", ok));
    try {
      const { port } = server.address() as AddressInfo;
      const there = billingWith({
        ...settings,
        RAZORPAY_API: `http://localhost:${port}`,
      });
      for (const call of [
        () => there.create(),
        () => there.read("sub_MadeUp"),
        () => there.cancel("sub_MadeUp", "now"),
      ])
        expect(await errorOf(call())).toBeInstanceOf(BillingDown);
    } finally {
      server.closeAllConnections();
      server.close();
    }
    expect(seen).toEqual([
      "POST /v1/subscriptions",
      "GET /v1/subscriptions/sub_MadeUp",
      "POST /v1/subscriptions/sub_MadeUp/cancel",
    ]);
  });
});

/**
 * The script in a folder with its own .env.local, so that it cannot see the
 * real one, and with a stand-in for fetch loaded before it. Like Razorpay the
 * stand-in refuses events in any form but names set to true.
 */
describe("the scripts", () => {
  const hook = "https://shepley.example/api/billing/razorpay";
  const events = [
    "authenticated",
    "activated",
    "charged",
    "pending",
    "halted",
    "cancelled",
    "completed",
    "paused",
    "resumed",
    "updated",
  ].map((name) => `subscription.${name}`);
  const named = (names: string[], on: boolean) =>
    Object.fromEntries(names.map((name) => [name, on]));
  const off = { "payment.failed": false, "refund.created": false };
  const old = {
    id: "MadeUpHook",
    url: "https://old.example/x",
    active: false,
    events: { ...named(events, false), ...off },
  };
  const right = {
    id: old.id,
    url: hook,
    active: true,
    events: { ...off, ...named(events, true) },
  };
  const list = (...items: object[]) => ({ count: items.length, items });

  const run = (
    args: string[],
    answers: unknown[],
    more: object = {},
    script = "razorpay-billing.mjs",
  ) => {
    mkdirSync(".local", { recursive: true });
    const cwd = mkdtempSync(resolve(".local", "razorpay-script-"));
    const env = {
      DATABASE_URL: "postgres://a",
      AUTH_DATABASE_URL: "postgres://b",
      BETTER_AUTH_SECRET: "x".repeat(32),
      BETTER_AUTH_URL: "http://localhost:3000",
      MAIL_TRANSPORT: "file",
      MAIL_FILE: "outbox.jsonl",
      ...settings,
      ...more,
    };
    const standIn = `
      import { appendFileSync } from "node:fs";
      const answers = ${JSON.stringify(answers)};
      globalThis.fetch = async (url, { method, body, redirect } = {}) => {
        const sent = body && JSON.parse(body);
        appendFileSync("asked", JSON.stringify({ url, method, body: sent }) + "\\n");
        if (redirect !== "error") {
          console.error("follows an answer that leads elsewhere");
          process.exit(1);
        }
        const { events } = sent ?? {};
        if (events && (Array.isArray(events) || Object.values(events).some((on) => on !== true)))
          return new Response("Test Person", { status: 400 });
        const next = answers.shift();
        if (typeof next === "number") return new Response("Test Person", { status: next });
        return typeof next === "string" ? new Response(next) : Response.json(next);
      };`;
    try {
      writeFileSync(join(cwd, "asked"), "");
      writeFileSync(
        join(cwd, ".env.local"),
        Object.entries(env)
          .map(([name, value]) => `${name}=${value}\n`)
          .join(""),
      );
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [
          "--import",
          `data:text/javascript,${encodeURIComponent(standIn)}`,
          resolve("scripts", script),
          ...args,
        ],
        {
          cwd,
          encoding: "utf8",
          // Nothing of this process's settings, only what a program needs.
          env: {
            NODE_ENV: "test",
            PATH: process.env.PATH,
            SystemRoot: process.env.SystemRoot,
          },
        },
      );
      const asked = readFileSync(join(cwd, "asked"), "utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as Asked);
      const printed = stdout + stderr;
      for (const secret of [
        settings.RAZORPAY_KEY_ID,
        settings.RAZORPAY_KEY_SECRET,
        settings.RAZORPAY_WEBHOOK_SECRET,
        "rzp_live_",
        "Test",
      ])
        expect(printed.includes(secret), "prints a secret or a body").toBe(
          false,
        );
      return { status, stdout, stderr, asked };
    } finally {
      rmSync(cwd, { recursive: true });
    }
  };

  test("without an address it checks the plan and changes nothing", () => {
    const { status, stdout, asked } = run([], [plan]);
    expect(stdout).toBe("plan_MadeUp ok\n");
    expect(status).toBe(0);
    expect(asked).toEqual([{ url: `${api}/plans/plan_MadeUp`, method: "GET" }]);
  });

  test.for([
    ["amount", { item: { ...plan.item, amount: 399_901 } }],
    ["currency", { item: { ...plan.item, currency: "USD" } }],
    ["period", { period: "yearly" }],
    ["interval", { interval: 2 }],
  ] as const)("a plan with another %s stops it", ([name, more]) => {
    const { status, stderr, asked } = run(
      ["https://shepley.example"],
      [{ ...plan, ...more }],
    );
    expect(stderr).toContain(`plan_MadeUp has another ${name}`);
    expect(status).toBe(1);
    expect(asked).toHaveLength(1);
  });

  test("with an address it changes the webhook that is there, and looks again", () => {
    const { status, stdout, asked } = run(
      ["https://shepley.example"],
      [plan, list(old), right, list(right)],
    );
    expect(stdout).toBe("plan_MadeUp ok\nMadeUpHook active\n");
    expect(status).toBe(0);
    expect(asked.slice(1)).toEqual([
      { url: `${api}/webhooks`, method: "GET" },
      {
        url: `${api}/webhooks/MadeUpHook`,
        method: "PUT",
        body: {
          url: hook,
          active: true,
          secret: "w".repeat(32),
          events: named(events, true),
        },
      },
      { url: `${api}/webhooks`, method: "GET" },
    ]);
  });

  test.for([
    ["none", [], "There is no webhook"],
    ["two", [old, { ...old, id: "MadeUpOther" }], "MadeUpHook, MadeUpOther"],
  ] as const)("%s there: it stops and changes nothing", ([
    ,
    hooks,
    message,
  ]) => {
    const { status, stderr, asked } = run(
      ["https://shepley.example"],
      [plan, list(...hooks)],
    );
    expect(stderr).toContain(message);
    expect(status).toBe(1);
    expect(asked.map(({ method }) => method)).toEqual(["GET", "GET"]);
  });

  test.for([
    ["off", { ...right, active: false }],
    ["at another address", { ...right, url: old.url }],
    [
      "without an event",
      { ...right, events: { ...right.events, [events[0]]: false } },
    ],
  ] as const)("a webhook that is still %s is not called right", ([, now]) => {
    const { status, stderr } = run(
      ["https://shepley.example"],
      [plan, list(old), now, list(now)],
    );
    expect(stderr).toContain("MadeUpHook is not as asked");
    expect(status).toBe(1);
  });

  test.for([
    ["a 400", 400],
    ["no JSON", "Test Person"],
  ] as const)("%s stops it and shows no body", ([, answer]) => {
    const { status, stderr } = run([], [answer]);
    expect(stderr).toMatch(/Razorpay (refused|sent)/);
    expect(status).toBe(1);
  });

  test.for([
    [
      "a live key",
      [],
      { RAZORPAY_KEY_ID: LIVE_KEY },
      "RAZORPAY_KEY_ID: a live key is for the live site alone",
    ],
    [
      "a live key, with the settings of the live site",
      ["https://shepley.example"],
      {
        RAZORPAY_KEY_ID: LIVE_KEY,
        VERCEL_ENV: "production",
        BETTER_AUTH_URL: "https://shepley.example",
        MAIL_TRANSPORT: "resend",
        RESEND_API_KEY: "made-up",
        MAIL_FROM: "hello@shepley.example",
        CONTACT_NAME: "Example Traders",
        CONTACT_EMAIL: "hello@shepley.example",
        CONTACT_PHONE: "+91 00000 00000",
        CONTACT_ADDRESS: "1 Example Street",
      },
      "RAZORPAY_KEY_ID is not a test key",
    ],
    [
      "the two keys alone",
      [],
      { RAZORPAY_WEBHOOK_SECRET: "", RAZORPAY_TEAM_PLAN: "" },
      "RAZORPAY_TEAM_PLAN and RAZORPAY_WEBHOOK_SECRET are not set",
    ],
    [
      "an address without https",
      ["http://shepley.example"],
      {},
      "must begin with https://",
    ],
  ] as const)("%s: nothing is asked", ([, args, more, message]) => {
    const { status, stderr, asked } = run([...args], [], more);
    expect(stderr).toContain(message);
    expect(status).toBe(1);
    expect(asked).toEqual([]);
  });

  test("the one that makes a test payment refuses a live key too", () => {
    const { status, stderr, asked } = run(
      [],
      [],
      { RAZORPAY_KEY_ID: LIVE_KEY },
      "razorpay-test-payment.mjs",
    );
    expect(stderr).toContain("RAZORPAY_KEY_ID is not a test key");
    expect(status).toBe(1);
    expect(asked).toEqual([]);
  });
});
