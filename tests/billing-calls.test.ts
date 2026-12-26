import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { inspect } from "node:util";
import { afterEach, describe, expect, test, vi } from "vitest";
import { plans } from "@/billing/plans";
import { BillingDown, billing, billingWith } from "@/billing/razorpay";
import recorded from "./fixtures/razorpay-subscription.json";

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
const says = (more: object = {}, status = 200) => {
  return () => Response.json({ ...recorded, ...more }, { status });
};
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

  test("a live key is refused before anything is sent", async () => {
    const asked = answering();
    const live = billingWith({
      ...settings,
      RAZORPAY_KEY_ID: "rzp_live_MadeUp",
    });
    for (const call of [
      live.create(),
      live.read("sub_MadeUp"),
      live.cancel("sub_MadeUp", "now"),
    ])
      expect((await errorOf(call)).message).toBe(
        "RAZORPAY_KEY_ID is not a test key",
      );
    expect(asked).toEqual([]);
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
    const asked = answering(says({ status, current_end: 1_800_748_800 }));
    expect(await team.read("sub_MadeUp")).toEqual({
      ...created,
      status,
      currentEnd: new Date("2027-01-24T00:00:00Z"),
    });
    expect(asked).toMatchObject([
      { url: `${api}/subscriptions/sub_MadeUp`, method: "GET" },
    ]);
  });

  test("nothing about a person is kept", async () => {
    answering(
      says({
        customer_id: "cust_MadeUp",
        customer_email: "someone@example.com",
        customer_contact: "+910000000000",
        payment_method: "card",
        notes: { note: "x" },
      }),
    );
    expect(await team.read("sub_MadeUp")).toEqual(created);
  });

  test("an answer that only names its plan: the plan is asked for its amount", async () => {
    const asked = answering(says({ plan: undefined }), () =>
      Response.json({
        ...recorded.plan,
        item: { ...recorded.plan.item, amount: 100 },
      }),
    );
    expect(await team.read("sub_MadeUp")).toEqual({ ...created, paise: 100 });
    expect(asked.map(({ url }) => url)).toEqual([
      `${api}/subscriptions/sub_MadeUp`,
      `${api}/plans/plan_MadeUp`,
    ]);
  });

  test("an id cannot change the path", async () => {
    const asked = answering(says(), says());
    await team.read("sub_x/../y?z");
    await team.cancel("sub_x/../y?z", "now");
    expect(asked.map(({ url }) => url)).toEqual([
      `${api}/subscriptions/sub_x%2F..%2Fy%3Fz`,
      `${api}/subscriptions/sub_x%2F..%2Fy%3Fz/cancel`,
    ]);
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
    const { message } = await errorOf(team.create());
    expect(message).toBe("Razorpay sent a link to another host");
  });

  test("may be the stand-in's in the browser tests, and no other", async () => {
    const browser = billingWith({ ...settings, RAZORPAY_API: local });
    answering(
      says({ short_url: `${local}/pay/sub_MadeUp` }),
      says({ short_url: `${local}0/pay/sub_MadeUp` }),
    );
    expect((await browser.create()).url).toBe(`${local}/pay/sub_MadeUp`);
    await errorOf(browser.create());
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
    const asked = answering(refuses, says({ status }));
    expect((await team.cancel("sub_MadeUp", "now")).status).toBe(status);
    expect(asked.map(({ method }) => method)).toEqual(["POST", "GET"]);
  });

  test("a refusal for one that goes on stays an error", async () => {
    answering(refuses, says({ status: "active" }));
    const error = await errorOf(team.cancel("sub_MadeUp", "now"));
    expect(error).not.toBeInstanceOf(BillingDown);
    expect(error.message).toBe("Razorpay refused: 400");
  });

  test.for([
    500, 401, 429,
  ])("only a 400 makes it look: %i does not", async (status) => {
    const asked = answering(
      () => new Response("Test Person", { status }),
      says({ status: "cancelled" }),
    );
    const { message } = await errorOf(team.cancel("sub_MadeUp", "now"));
    expect(message).toContain(String(status));
    expect(asked).toHaveLength(1);
  });
});

describe("when the answer is none", () => {
  const calls = {
    create: () => team.create(),
    read: () => team.read("sub_MadeUp"),
    cancel: () => team.cancel("sub_MadeUp", "at_end"),
  };
  const names = Object.keys(calls) as (keyof typeof calls)[];

  test.for(names)("%s: a 500 is Razorpay being down", async (name) => {
    answering(() => new Response("Test Person", { status: 500 }));
    const error = await errorOf(calls[name]());
    expect(error).toBeInstanceOf(BillingDown);
  });

  test.for(
    names,
  )("%s: nothing in 8 seconds is Razorpay being down", async (name) => {
    const timeout = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation(() => AbortSignal.abort());
    vi.stubGlobal("fetch", async (_: string, { signal }: RequestInit) => {
      signal?.throwIfAborted();
      return says()();
    });
    const error = await errorOf(calls[name]());
    expect(error).toBeInstanceOf(BillingDown);
    expect(timeout.mock.calls).toEqual([[8_000]]);
  });

  test("the 8 seconds are for a whole call, also when it asks twice", async () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");
    answering(refuses, says({ status: "cancelled", plan: undefined }), () =>
      Response.json(recorded.plan),
    );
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
    expect(await errorOf(team.read("sub_x"))).toBeInstanceOf(BillingDown);
    expect(await errorOf(team.read("sub_x"))).toBeInstanceOf(BillingDown);
  });

  test("a 400 is an error, and not Razorpay being down", async () => {
    answering(refuses, refuses);
    for (const call of [team.create(), team.read("sub_MadeUp")]) {
      const error = await errorOf(call);
      expect(error).not.toBeInstanceOf(BillingDown);
      expect(error.message).toBe("Razorpay refused: 400");
    }
  });

  test.for([
    ["no JSON", () => new Response("Test Person")],
    ["another form", () => Response.json({ id: "Test Person" })],
    ["a list", () => Response.json(["Test Person"])],
    ["a date in words", says({ current_end: "Test Person" })],
    ["no state", says({ status: undefined })],
  ] as const)("%s is an error that does not show it", async ([, answer]) => {
    answering(answer);
    const error = await errorOf(team.read("sub_MadeUp"));
    expect(error).not.toBeInstanceOf(BillingDown);
    expect(error.message).toMatch(/^Razorpay sent /);
  });
});

/**
 * The script in a folder with its own .env.local, so that it cannot see the
 * real one, and with a stand-in for fetch loaded before it.
 */
describe("scripts/razorpay-billing.mjs", () => {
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
  const old = {
    id: "MadeUpHook",
    url: "https://old.example/x",
    active: false,
    events: ["payment.failed"],
  };
  const right = { id: old.id, url: hook, active: true, events };
  const list = (...items: object[]) => ({ count: items.length, items });

  const run = (args: string[], answers: unknown[], more: object = {}) => {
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
      globalThis.fetch = async (url, { method, body } = {}) => {
        appendFileSync("asked", JSON.stringify({ url, method, body: body && JSON.parse(body) }) + "\\n");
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
          resolve("scripts/razorpay-billing.mjs"),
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
    const { status, stdout, asked } = run([], [recorded.plan]);
    expect(stdout).toBe("plan_MadeUp ok\n");
    expect(status).toBe(0);
    expect(asked).toEqual([{ url: `${api}/plans/plan_MadeUp`, method: "GET" }]);
  });

  test.for([
    ["amount", { item: { ...recorded.plan.item, amount: 399_901 } }],
    ["currency", { item: { ...recorded.plan.item, currency: "USD" } }],
    ["period", { period: "yearly" }],
    ["interval", { interval: 2 }],
  ] as const)("a plan with another %s stops it", ([name, more]) => {
    const { status, stderr, asked } = run(
      ["https://shepley.example"],
      [{ ...recorded.plan, ...more }],
    );
    expect(stderr).toContain(`plan_MadeUp has another ${name}`);
    expect(status).toBe(1);
    expect(asked).toHaveLength(1);
  });

  test("with an address it changes the webhook that is there, and looks again", () => {
    const { status, stdout, asked } = run(
      ["https://shepley.example"],
      [recorded.plan, list(old), right, list(right)],
    );
    expect(stdout).toBe("plan_MadeUp ok\nMadeUpHook active\n");
    expect(status).toBe(0);
    expect(asked.slice(1)).toEqual([
      { url: `${api}/webhooks`, method: "GET" },
      {
        url: `${api}/webhooks/MadeUpHook`,
        method: "PUT",
        body: { url: hook, active: true, secret: "w".repeat(32), events },
      },
      { url: `${api}/webhooks`, method: "GET" },
    ]);
  });

  test("it makes the webhook where there is none", () => {
    const { status, asked } = run(
      ["https://shepley.example/"],
      [recorded.plan, list(), right, list(right)],
    );
    expect(status).toBe(0);
    expect(asked[2]).toMatchObject({
      url: `${api}/webhooks`,
      method: "POST",
      body: { url: hook },
    });
  });

  test("two webhooks: it does not guess which one", () => {
    const { status, stderr, asked } = run(
      ["https://shepley.example"],
      [recorded.plan, list(old, { ...old, id: "MadeUpOther" })],
    );
    expect(stderr).toContain("MadeUpHook, MadeUpOther");
    expect(status).toBe(1);
    expect(asked).toHaveLength(2);
  });

  test.for([
    ["off", { ...right, active: false }],
    ["at another address", { ...right, url: old.url }],
    ["without an event", { ...right, events: events.slice(1) }],
  ] as const)("a webhook that is still %s is not called right", ([, now]) => {
    const { status, stderr } = run(
      ["https://shepley.example"],
      [recorded.plan, list(old), now, list(now)],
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
      { RAZORPAY_KEY_ID: "rzp_live_MadeUp" },
      "RAZORPAY_KEY_ID: must begin",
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
});
