import { createHmac, randomUUID } from "node:crypto";
import { beforeEach, describe, expect, test, vi } from "vitest";
import { POST } from "@/app/api/billing/razorpay/route";
import { standing } from "@/billing/subscription";
import { authDb } from "@/db/client";
import recorded from "./fixtures/razorpay-subscription.json";
import { bareWorkspace, owner } from "./helpers/db";
import { liveKeys } from "./helpers/live-keys";

// Made up, and at an address where nobody answers: whatever this file forgets
// to stand in for reaches no Razorpay.
const settings = vi.hoisted(() => {
  const made = {
    RAZORPAY_API: "http://localhost:9",
    RAZORPAY_KEY_ID: "rzp_test_MadeUp",
    RAZORPAY_KEY_SECRET: "made-up-secret",
    RAZORPAY_WEBHOOK_SECRET: "w".repeat(32),
    RAZORPAY_TEAM_PLAN: "plan_MadeUp",
  };
  Object.assign(process.env, made);
  return made;
});

/** What Razorpay has, by id. Silent for one it is not told of. */
const razorpay = new Map<string, { status: string; current_end: number }>();
let asked: string[];
let log: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  asked = [];
  log = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const id = url.split("/").at(-1) as string;
    asked.push(`${init.method} ${id}`);
    const has = razorpay.get(id);
    if (!has) throw new Error("connection lost");
    return Response.json({ ...recorded.read, id, ...has });
  });
});

const inAMonth = () => Math.floor(Date.now() / 1_000) + 30 * 86_400;
/** A subscription that is `ours` in our own row and `theirs` at Razorpay. */
async function has(ours: string, theirs?: string) {
  const ws = await bareWorkspace();
  const id = `sub_${randomUUID().replaceAll("-", "")}`;
  await owner.query(
    `insert into auth.subscription (id, organization_id, status, url)
     values ($1, $2, $3, 'https://rzp.io/rzp/MadeUp')`,
    [id, ws, ours],
  );
  const becomes = (status: string) =>
    razorpay.set(id, { status, current_end: inAMonth() });
  if (theirs) becomes(theirs);
  return { ws, id, becomes };
}

/** An event as Razorpay sends it, with more in it than anybody reads. */
const event = (id: string, name = "activated", minutesAgo = 0) => ({
  entity: "event",
  account_id: "acc_MadeUp",
  event: `subscription.${name}`,
  contains: ["subscription"],
  payload: {
    subscription: {
      entity: { ...recorded.read, id, status: name, current_end: inAMonth() },
    },
    payment: {
      entity: { email: "kim@example.com", card: { last4: "4242" } },
    },
  },
  created_at: Math.floor(Date.now() / 1_000) - minutesAgo * 60,
});
const signatureOf = (body: string | Uint8Array) =>
  createHmac("sha256", settings.RAZORPAY_WEBHOOK_SECRET)
    .update(body)
    .digest("hex");
const send = (
  body: BodyInit,
  signature: string | undefined,
  post: typeof POST = POST,
) =>
  post(
    new Request("http://localhost:3000/api/billing/razorpay", {
      method: "POST",
      headers:
        signature === undefined ? {} : { "x-razorpay-signature": signature },
      body,
      duplex: "half",
    } as RequestInit),
  );
/** Sent and signed as Razorpay does it. */
const knock = (what: object) => {
  const body = JSON.stringify(what);
  return send(body, signatureOf(body));
};
const taken = async (res: Response) => {
  expect(await res.json()).toEqual({ ok: true });
  expect(res.status).toBe(200);
};
/** Of a wrong signature nothing is logged: anybody could fill the log. */
const refused = async (res: Response, logged: string[][] = []) => {
  expect(await res.json()).toEqual({ error: "bad_request" });
  expect(res.status).toBe(400);
  expect(asked).toEqual([]);
  expect(log.mock.calls).toEqual(logged);
};
/** Razorpay itself sent it. The log says so, and nothing out of it. */
const SIGNED = [
  [
    "POST /api/billing/razorpay: a signed event was refused, for its form or its time",
  ],
];

describe("what the row says after a knock is what Razorpay says when asked", () => {
  test("the same event twice, and the end told before the beginning", async () => {
    const { ws, id, becomes } = await has("created", "active");
    const twice = event(id, "activated");
    for (const one of [twice, twice, event(id, "cancelled"), twice]) {
      await taken(await knock(one));
      expect(await standing(ws)).toMatchObject({
        plan: "team",
        status: "active",
        until: expect.any(Date),
      });
    }
    becomes("cancelled");
    for (const one of [event(id, "cancelled"), event(id, "activated"), twice]) {
      await taken(await knock(one));
      expect(await standing(ws)).toMatchObject({
        plan: "sandbox",
        status: "cancelled",
      });
    }
    expect(asked).toEqual(Array(7).fill(`GET ${id}`));
  });

  test("an event that claims Team is not believed", async () => {
    const { ws, id } = await has("active", "halted");
    await taken(await knock(event(id, "active")));
    expect(await standing(ws)).toMatchObject({
      plan: "sandbox",
      status: "halted",
    });
  });

  test("one we do not have gets the same answer, and Razorpay is not asked", async () => {
    await taken(await knock(event("sub_Nobody")));
    expect(asked).toEqual([]);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("once payments are real", () => {
  const row = async (id: string) =>
    (await owner.query("select * from auth.subscription where id = $1", [id]))
      .rows;

  test("a late message about one of the test, rightly signed, is answered, changes nothing and asks nothing", async () => {
    // Paid with a test card, and Razorpay would say so.
    const { ws, id } = await has("created", "active");
    const before = await row(id);
    liveKeys();
    for (const name of ["activated", "charged", "cancelled"])
      await taken(await knock(event(id, name)));
    expect(asked).toEqual([]);
    expect(await row(id)).toEqual(before);
    expect((await standing(ws)).plan).toBe("sandbox");
    expect(log).not.toHaveBeenCalled();
  });

  test("one about a live subscription is asked about, and with the keys of the test it is not", async () => {
    const { ws, id } = await has("created", "active");
    await owner.query(
      "update auth.subscription set live = true where id = $1",
      [id],
    );
    await taken(await knock(event(id)));
    expect(asked).toEqual([]);
    liveKeys();
    await taken(await knock(event(id)));
    expect(asked).toEqual([`GET ${id}`]);
    expect((await standing(ws)).plan).toBe("team");
  });
});

describe("refused, with nothing asked and nothing changed", () => {
  const signatures: [string, (right: string) => string | undefined][] = [
    ["none", () => undefined],
    ["an empty one", () => ""],
    ["one that is shorter", (right) => right.slice(0, -1)],
    ["one that is longer", (right) => `${right}0`],
    ["one in upper case", (right) => right.toUpperCase()],
    ["as many letters, but more bytes", (right) => `\u00e9${right.slice(1)}`],
    [
      "one with another secret",
      () => createHmac("sha256", "another").update("x").digest("hex"),
    ],
  ];
  test.each(signatures)("the signature: %s", async (_, change) => {
    const { ws, id } = await has("created", "active");
    const body = JSON.stringify(event(id));
    await refused(await send(body, change(signatureOf(body))));
    expect((await standing(ws)).status).toBe("created");
    // The same bytes with the right one are taken.
    await taken(await send(body, signatureOf(body)));
  });

  test("a right signature over other bytes, also ones that mean the same", async () => {
    const { id } = await has("created", "active");
    const body = JSON.stringify(event(id));
    for (const other of [
      JSON.stringify(event("sub_Other")),
      ` ${body}`,
      JSON.stringify(event(id), null, 2),
    ])
      await refused(await send(other, signatureOf(body)));
  });

  test("the bytes are signed, not the text they are read as", async () => {
    const body = Buffer.from(
      JSON.stringify(event("sub_Nobody", "activ\u007fted")),
    );
    body[body.indexOf(0x7f)] = 0xff; // No byte of any text.
    await refused(await send(body, signatureOf(body.toString())));
    await taken(await send(body, signatureOf(body)));
  });

  test("nothing is parsed before the signature is right", async () => {
    const parse = vi.spyOn(JSON, "parse");
    const body = JSON.stringify(event("sub_MadeUp"));
    const res = await send(body, "0".repeat(64));
    expect(parse).not.toHaveBeenCalled();
    await refused(res);
  });

  test.each([
    ["26 hours old", 26 * 60, false],
    ["just under 25 hours old, as Razorpay repeats for 24", 25 * 60 - 1, true],
    ["just over 25 hours old", 25 * 60 + 1, false],
    ["4 minutes ahead", -4, true],
    ["6 minutes ahead", -6, false],
  ])("an event %s", async (_, minutesAgo, good) => {
    const { id } = await has("created", "active");
    const res = await knock(event(id, "activated", minutesAgo));
    await (good ? taken(res) : refused(res, SIGNED));
  });

  const good = event("sub_MadeUp");
  test.each([
    ["no JSON", "subscription"],
    ["nothing", ""],
    ["null", "null"],
    ["a list", "[]"],
    ["no time", JSON.stringify({ ...good, created_at: undefined })],
    ["a time as text", JSON.stringify({ ...good, created_at: "now" })],
    ["no subscription", JSON.stringify({ ...good, payload: {} })],
    [
      "an id that is none, and that Postgres cannot take",
      JSON.stringify(event("sub_\0")),
    ],
    ["a way to somewhere else", JSON.stringify(event("sub_x/../../payments"))],
  ])("signed, but %s", async (_, body) =>
    refused(await send(body, signatureOf(body)), SIGNED));

  test("more than 64 KB, though signed: dropped at the bound, and the connection with it", async () => {
    const { id } = await has("created", "active");
    const padded = (bytes: number) =>
      JSON.stringify(event(id)).padEnd(bytes, " ");
    const res = await send(padded(65_537), signatureOf(padded(65_537)));
    expect(res.headers.get("connection")).toBe("close");
    await refused(res);
    await taken(await send(padded(65_536), signatureOf(padded(65_536))));
  });

  test("a body that breaks off", async () => {
    const broken = new ReadableStream({
      pull: (to) => to.error(new Error("aborted")),
    });
    await refused(await send(broken, signatureOf("")));
  });
});

describe("to be tried again", () => {
  test("Razorpay does not answer: 503, and the row is as it was", async () => {
    const { ws, id, becomes } = await has("created");
    const before = await standing(ws);
    const res = await knock(event(id, "activated"));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "try_again" });
    expect(await standing(ws)).toEqual(before);
    // Nothing of the event, and not whose it is.
    expect(log.mock.calls).toEqual([
      ["POST /api/billing/razorpay: The connection to Razorpay failed"],
    ]);
    becomes("active");
    await taken(await knock(event(id, "activated")));
    expect((await standing(ws)).plan).toBe("team");
  });

  test("so does a database that is gone", async () => {
    const { id } = await has("created", "active");
    vi.spyOn(authDb, "select").mockImplementationOnce(() => {
      throw new Error(`Failed query: ${id}`, {
        cause: new Error("connection lost"),
      });
    });
    expect((await knock(event(id))).status).toBe(503);
    expect(log.mock.calls).toEqual([
      ["POST /api/billing/razorpay: connection lost"],
    ]);
  });
});

test.each([
  ["no settings", Object.keys(settings)],
  ["the two keys alone", ["RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_TEAM_PLAN"]],
])("with %s there is nothing here", async (_, without) => {
  for (const name of without) vi.stubEnv(name, "");
  vi.resetModules();
  const route = await import("@/app/api/billing/razorpay/route").finally(() =>
    vi.unstubAllEnvs(),
  );
  const body = JSON.stringify(event("sub_MadeUp"));
  for (const signature of [
    undefined,
    signatureOf(body),
    createHmac("sha256", "").update(body).digest("hex"),
  ]) {
    const res = await send(body, signature, route.POST);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  }
  expect(asked).toEqual([]);
});
