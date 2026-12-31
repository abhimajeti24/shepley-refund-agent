import { randomUUID } from "node:crypto";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { start } from "workflow/api";
import { openCase } from "@/agent/cases";
import { apiErrors } from "@/api/facts";
import { makeKey, revokeKey } from "@/api/keys";
import { GET } from "@/app/api/v1/cases/[id]/route";
import { POST } from "@/app/api/v1/tickets/route";
import { openAsk } from "@/asks/asks";
import { BillingDown, billing, type Remote } from "@/billing/razorpay";
import { withWorkspace } from "@/db/client";
import { cases, decisions } from "@/db/schema";
import { saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { past } from "./helpers/cases";
import { owner } from "./helpers/db";
import { liveKeys } from "./helpers/live-keys";
import { shop } from "./helpers/shop";

// No workflow runs here: a start gives a run id and nothing else happens.
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  start: vi.fn(async () => ({ runId: `wrun_${Math.random()}` })),
}));

// A failing assertion prints what it was given, so a key is never given to one.

const guests: string[] = [];
// Guests are counted, and pnpm test runs the guest tests on this database next.
afterAll(() =>
  owner.query(
    `update auth."user" set guest = false where id = any($1::text[])`,
    [guests],
  ),
);
afterEach(() => vi.restoreAllMocks());

/** A shop with its sample orders, no case, and a key to it. */
async function keyed({ guest = false } = {}) {
  const ws = await shop();
  await owner.query("delete from cases where workspace_id = $1", [ws]);
  // A guest's shop has its guest's id.
  const userId = guest ? ws : randomUUID();
  if (guest) guests.push(userId);
  await owner.query(
    `insert into auth."user" (id, name, email, guest) values ($1, 'Test', $2, $3)`,
    [userId, `${userId}@example.com`, guest],
  );
  const member = {
    userId,
    workspaceId: ws,
    role: "admin" as const,
    ...(guest && { guest }),
  };
  const made = await makeKey(member, "Till");
  if (typeof made === "string") throw new Error(made);
  return { ws, member, key: made.key, keyId: made.id };
}

const ticket = {
  from: "c1@example.com",
  subject: "Torn hat",
  message: "It came torn. SECRET-WORDS",
};

type Sent = {
  authorization?: string | null;
  idempotency?: string | null;
  type?: string | null;
  length?: string;
  body?: BodyInit;
};
function post(key: string, sent: Sent = {}) {
  const {
    authorization = `Bearer ${key}`,
    idempotency = "order-1",
    type = "application/json",
    length,
    body = JSON.stringify(ticket),
  } = sent;
  const headers = new Headers();
  if (authorization !== null) headers.set("authorization", authorization);
  if (idempotency !== null) headers.set("idempotency-key", idempotency);
  if (type !== null) headers.set("content-type", type);
  if (length !== undefined) headers.set("content-length", length);
  const req = new Request("http://localhost:3000/api/v1/tickets", {
    method: "POST",
    headers,
    body,
    duplex: "half",
  } as RequestInit);
  return POST(req, { params: Promise.resolve({}) });
}
const read = (key: string, id: string) =>
  GET(
    new Request(`http://localhost:3000/api/v1/cases/${id}`, {
      headers: { authorization: `Bearer ${key}` },
    }),
    { params: Promise.resolve({ id }) },
  );

const query = pg.Client.prototype.query as (...args: unknown[]) => unknown;
const textOf = (asked: unknown) =>
  typeof asked === "string" ? asked : (asked as { text?: string }).text;
/** Every query with these words in it fails. */
const failOn = (words: string) =>
  vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
    this: pg.Client,
    ...args: unknown[]
  ) {
    if (!textOf(args[0])?.includes(words)) return query.apply(this, args);
    const lost = new Error("connection lost");
    // What asks the pool itself waits for a call instead of a promise.
    const told = args.at(-1);
    return typeof told === "function" ? told(lost) : Promise.reject(lost);
  } as never);
/** `then` runs once, after the first query with these words has its rows. */
function onceAfter(words: string, then: () => Promise<void>) {
  let done = false;
  vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
    this: pg.Client,
    ...args: unknown[]
  ) {
    const rows = query.apply(this, args);
    if (done || !textOf(args[0])?.includes(words)) return rows;
    done = true;
    return (rows as Promise<unknown>).then(async (found) => {
      await then();
      return found;
    });
  } as never);
}

/** The status, the code and the sentence of an error. */
async function failed(res: Response) {
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  const { error, message, ...more } = await res.json();
  expect(more).toEqual({});
  return [res.status, error, message];
}
const bad = (message: string) => [400, "bad_request", message];
const usual = (code: keyof typeof apiErrors) => [
  apiErrors[code].status,
  code,
  apiErrors[code].message,
];
const casesOf = async (ws: string) =>
  (await owner.query("select id from cases where workspace_id = $1", [ws]))
    .rows;

test("the codes and statuses are the ones promised", () =>
  expect(
    Object.fromEntries(
      Object.entries(apiErrors).map(([code, e]) => [code, e.status]),
    ),
  ).toEqual({
    bad_request: 400,
    idempotency_key_missing: 400,
    bad_key: 401,
    shop_full: 403,
    plan_full: 403,
    not_found: 404,
    not_ready: 409,
    key_reused: 409,
    too_large: 413,
    too_many_requests: 429,
    internal: 500,
  }));

test("a ticket is answered with its case, and the same again with the same", async () => {
  const { ws, key } = await keyed();
  const first = await post(key);
  expect(first.status).toBe(201);
  expect(first.headers.get("cache-control")).toBe("private, no-store");
  expect(first.headers.get("idempotent-replayed")).toBeNull();
  expect(first.headers.get("access-control-allow-origin")).toBeNull();
  const made = await first.json();
  const [{ id }] = await casesOf(ws);
  expect(made).toEqual({
    id,
    state: "working",
    subject: "Torn hat",
    openedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/),
    action: null,
    reply: null,
    question: null,
    url: `http://localhost:3000/cases/${id}`,
  });

  const again = await post(key, {
    type: "Application/JSON; charset=utf-8",
  });
  expect(again.status).toBe(201);
  expect(again.headers.get("idempotent-replayed")).toBe("true");
  expect(await again.json()).toEqual(made);
  expect(await casesOf(ws)).toHaveLength(1);

  const got = await read(key, id);
  expect(got.status).toBe(200);
  expect(got.headers.get("cache-control")).toBe("private, no-store");
  expect(await got.json()).toEqual(made);
});

test("a missing, malformed, unknown and revoked key get the same answer", async () => {
  const { ws, member, key, keyId } = await keyed();
  const unknown = `shp_${"a".repeat(43)}`;
  const answers = [
    await post(key, { authorization: null }),
    await post(key, { authorization: "Bearer nothing" }),
    await post(unknown),
  ];
  expect((await revokeKey(member, keyId)) === "ok").toBe(true);
  answers.push(await post(key), await read(key, "case1"));
  for (const res of answers)
    expect(await failed(res)).toEqual(usual("bad_key"));
  expect(await casesOf(ws)).toEqual([]);
});

test("the Idempotency-Key: missing, and not 1 to 200 printable characters", async () => {
  const { ws, key } = await keyed();
  for (const idempotency of [null, "", "  "])
    expect(await failed(await post(key, { idempotency }))).toEqual(
      usual("idempotency_key_missing"),
    );
  for (const idempotency of ["a".repeat(201), "a\tb", "caf\u00e9"])
    expect(await failed(await post(key, { idempotency }))).toEqual(
      bad("Idempotency-Key: 1 to 200 printable ASCII characters"),
    );
  expect(await casesOf(ws)).toEqual([]);
  expect(
    (await post(key, { idempotency: "a ~".padEnd(200, "!") })).status,
  ).toBe(201);
});

test("a body that is not a ticket is refused by the name of what is wrong, and never repeated", async () => {
  const { ws, key } = await keyed();
  const notObject = "The body is not a JSON object.";
  const unstorable = "no NUL characters and no half of an emoji";
  const long = "f".repeat(61);
  for (const [body, message] of [
    ["SECRET-WORDS", notObject],
    ["", notObject],
    ["[]", notObject],
    ["null", notObject],
    ['"SECRET-WORDS"', notObject],
    // Not UTF-8.
    [new Uint8Array([0x22, 0xff, 0x22]), notObject],
    [{}, "from: an email address of at most 254 characters"],
    [
      { ...ticket, from: "SECRET-WORDS" },
      "from: an email address of at most 254 characters",
    ],
    [{ ...ticket, subject: "" }, "subject: 1 to 200 characters"],
    [{ ...ticket, subject: 7 }, "subject: 1 to 200 characters"],
    [{ ...ticket, subject: "a\0b" }, `subject: ${unstorable}`],
    [
      { ...ticket, message: "m".repeat(10_001) },
      "message: 1 to 10,000 characters",
    ],
    [{ ...ticket, [long]: "SECRET-WORDS" }, `Unknown field: ${"f".repeat(60)}`],
    [{ form: "a@example.com" }, "Unknown field: form"],
  ] as const) {
    const sent =
      typeof body === "string" || body instanceof Uint8Array
        ? body
        : JSON.stringify(body);
    expect(await failed(await post(key, { body: sent as BodyInit }))).toEqual(
      bad(message),
    );
  }
  for (const type of [null, "text/plain", "application/jsonp"])
    expect(await failed(await post(key, { type }))).toEqual(
      bad("Content-Type must be application/json."),
    );
  expect(await casesOf(ws)).toEqual([]);
});

describe("a body of more than 64 KB", () => {
  /** A ticket padded with spaces to this many bytes: fine but for its size. */
  const padded = (bytes: number) => JSON.stringify(ticket).padEnd(bytes, " ");

  test.each([
    ["no Content-Length", undefined],
    ["a Content-Length that says less", "10"],
    ["a Content-Length that says so", "65537"],
  ])("is too large with %s", async (_, length) => {
    const { ws, key } = await keyed();
    const res = await post(key, { body: padded(65_537), length });
    // What is left unread would hold up the next request on this connection.
    expect(res.headers.get("connection")).toBe("close");
    expect(await failed(res)).toEqual(usual("too_large"));
    expect(await casesOf(ws)).toEqual([]);
  });

  test("65,536 bytes are taken, whatever Content-Length says", async () => {
    const { key } = await keyed();
    const res = await post(key, { body: padded(65_536), length: "999999" });
    expect(res.status).toBe(201);
  });

  test("is dropped at the bound, not read to its end", async () => {
    const { key } = await keyed();
    let sent = 0;
    const cancelled = vi.fn();
    const endless = new ReadableStream({
      pull(to) {
        sent += 1024;
        // Ends after 1 MB, so that reading it all fails the test, not the run.
        if (sent > 1_048_576) to.close();
        else to.enqueue(new Uint8Array(1024).fill(32));
      },
      cancel: cancelled,
    });
    expect(await failed(await post(key, { body: endless }))).toEqual(
      usual("too_large"),
    );
    expect(cancelled).toHaveBeenCalled();
    expect(sent).toBeLessThan(80_000);
  });
});

test("a body that breaks off is the sender's fault, and no log line", async () => {
  const { ws, key } = await keyed();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  let sent = false;
  const broken = new ReadableStream({
    pull(to) {
      if (sent) return to.error(new Error("aborted"));
      sent = true;
      to.enqueue(new TextEncoder().encode('{"from":'));
    },
  });
  expect(await failed(await post(key, { body: broken }))).toEqual(
    bad("The body broke off before its end."),
  );
  expect(log).not.toHaveBeenCalled();
  expect(await casesOf(ws)).toEqual([]);
});

test("another ticket under the same Idempotency-Key is key_reused", async () => {
  const { ws, key } = await keyed();
  await post(key);
  const other = JSON.stringify({ ...ticket, subject: "Torn stove" });
  expect(await failed(await post(key, { body: other }))).toEqual(
    usual("key_reused"),
  );
  expect(await casesOf(ws)).toHaveLength(1);
});

test("a guest's full shop takes no more", async () => {
  const { ws, key } = await keyed({ guest: true });
  await withWorkspace(ws, (tx) =>
    tx.insert(cases).values(
      Array.from({ length: 10 }, (_, i) => ({
        workspaceId: ws,
        id: `full${i}`,
        fromEmail: "c1@example.com",
        subject: "Help",
        message: "Please help.",
        state: "closed" as const,
      })),
    ),
  );
  expect(await failed(await post(key))).toEqual(usual("shop_full"));
});

describe("the cases of a plan", () => {
  const DAY = 86_400_000;
  const now = new Date("2026-12-15T12:00:00Z");
  const inDays = (n: number) => new Date(+now + n * DAY);
  /** What a read of Razorpay gives. */
  let razorpay: () => Partial<Remote> | Promise<Partial<Remote>>;
  let atRazorpay: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    // The date alone: what waits for the database goes on waiting.
    vi.setSystemTime(now);
    vi.mocked(start).mockClear();
    razorpay = () => {
      throw new Error("nobody should ask");
    };
    vi.spyOn(billing, "ready", "get").mockReturnValue(true);
    atRazorpay = vi.spyOn(billing, "read").mockImplementation(
      async (id) =>
        ({
          id,
          status: "active",
          currentEnd: inDays(30),
          url: "https://rzp.io/rzp/x",
          paise: null,
          ...(await razorpay()),
        }) as Remote,
    );
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Puts the shop on Team, or on what is left of it. */
  const subscribed = (
    ws: string,
    { status = "active", end = inDays(10) as Date | null, checked = now } = {},
  ) =>
    owner.query(
      `insert into auth.subscription (id, organization_id, status, current_end, url, checked_at)
       values ($1, $2, $3, $4, 'https://rzp.io/rzp/x', $5)`,
      [`sub_${randomUUID().replaceAll("-", "")}`, ws, status, end, checked],
    );
  /** Paid until yesterday, by what we have: Razorpay has to be asked. */
  const over = { end: inDays(-1), checked: inDays(-2) };
  const planFull = (n: number, more = ", or on a larger plan") => [
    403,
    "plan_full",
    `This workspace has used the ${n} cases of its plan for December. New tickets are taken again from 1 January (UTC)${more}.`,
  ];

  test("49 closed and 1 open is full: nothing is stored and nothing starts", async () => {
    const { ws, key } = await keyed();
    await past(ws, 49, { done: now });
    expect((await post(key)).status).toBe(201);
    const [before, starts] = [await casesOf(ws), vi.mocked(start).mock.calls];
    expect([before.length, starts.length]).toEqual([50, 1]);
    const log = vi.spyOn(console, "error");
    for (const idempotency of ["order-2", "order-3"])
      expect(await failed(await post(key, { idempotency }))).toEqual(
        planFull(50),
      );
    expect(await casesOf(ws)).toEqual(before);
    expect(starts).toHaveLength(1);
    expect(log).not.toHaveBeenCalled();
    // One that a person takes over does not count, so its place is free.
    await owner.query(
      "update cases set state = 'taken_over' where workspace_id = $1 and state = 'working'",
      [ws],
    );
    expect((await post(key, { idempotency: "order-2" })).status).toBe(201);
    expect(atRazorpay).not.toHaveBeenCalled();
  });

  test("five at once for the last place: one case, and the others are told that it is full", async () => {
    const { ws, key } = await keyed();
    await past(ws, 49, { done: now });
    const five = [1, 2, 3, 4, 5];
    // With five connections ready they really run side by side.
    await Promise.all(five.map(() => read(key, "no")));
    const all = await Promise.all(
      five.map((n) => post(key, { idempotency: `order-${n}` })),
    );
    const refused = all.filter((r) => r.status === 403);
    expect(refused).toHaveLength(4);
    for (const res of refused) expect(await failed(res)).toEqual(planFull(50));
    expect(await casesOf(ws)).toHaveLength(50);
  });

  test("the first moment of the next month takes tickets again, beside the open ones", async () => {
    const { ws, key } = await keyed();
    await past(ws, 48, { done: now });
    await past(ws, 2, { state: "waiting", opened: now });
    vi.setSystemTime("2026-12-31T23:59:59.999Z");
    expect(await failed(await post(key))).toEqual(planFull(50));
    vi.setSystemTime("2027-01-01T00:00:00.000Z");
    expect((await post(key)).status).toBe(201);
    await past(ws, 47, { done: new Date() });
    const [status, , message] = await failed(
      await post(key, { idempotency: "order-2" }),
    );
    expect([status, message]).toEqual([
      403,
      "This workspace has used the 50 cases of its plan for January. New tickets are taken again from 1 February (UTC), or on a larger plan.",
    ]);
  });

  test("a repeat gives its case however full it is, and asks nobody about the plan", async () => {
    const { ws, key } = await keyed();
    await subscribed(ws, over);
    const { id } = await (await post(key)).json();
    await past(ws, 250, { done: now });
    const plan = failOn('"subscription"');
    const again = await post(key);
    expect([again.status, (await again.json()).id]).toEqual([201, id]);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    const other = JSON.stringify({ ...ticket, subject: "Torn stove" });
    expect(await failed(await post(key, { body: other }))).toEqual(
      usual("key_reused"),
    );
    plan.mockRestore();
    expect(atRazorpay).not.toHaveBeenCalled();
  });

  test("a guest hears of the guest's own limit first", async () => {
    const { ws, key } = await keyed({ guest: true });
    await past(ws, 50, { done: now });
    expect(await failed(await post(key))).toEqual(usual("shop_full"));
  });

  test("Team takes 250, two at once for the last place too", async () => {
    const { ws, key } = await keyed();
    await subscribed(ws);
    await past(ws, 249, { done: now });
    const both = await Promise.all(
      ["order-1", "order-2"].map((idempotency) => post(key, { idempotency })),
    );
    expect(both.map((r) => r.status).sort()).toEqual([201, 403]);
    expect(
      await failed(both.find((r) => r.status === 403) as Response),
    ).toEqual(planFull(250, ""));
    expect(await casesOf(ws)).toHaveLength(250);
  });

  test("the same ticket twice at once, past Sandbox's number: one case", async () => {
    const { ws, key } = await keyed();
    await subscribed(ws);
    await past(ws, 60, { done: now });
    const both = await Promise.all([post(key), post(key)]);
    expect(both.map((r) => r.status)).toEqual([201, 201]);
    expect(await casesOf(ws)).toHaveLength(61);
  });

  test("a workspace that fell to Sandbox with more than 50 used is full", async () => {
    const { ws, key } = await keyed();
    await subscribed(ws, { status: "cancelled" });
    await past(ws, 80, { done: now });
    await past(ws, 40, { state: "waiting" });
    expect(await failed(await post(key))).toEqual(planFull(50));
    expect(await casesOf(ws)).toHaveLength(120);
  });

  test("open cases that fill the plan alone are named, as the next month does not free their places", async () => {
    const { ws, key } = await keyed();
    await past(ws, 7, { done: now });
    await past(ws, 120, { state: "waiting" });
    expect(await failed(await post(key))).toEqual([
      403,
      "plan_full",
      "This workspace has 120 open cases, and its plan covers 50 in a month. New tickets are taken again on a larger plan, or from 1 January (UTC) if fewer than 50 are open then.",
    ]);
  });

  test("no larger plan is named where it would take no more, or cannot be had", async () => {
    const { ws, key } = await keyed();
    await subscribed(ws, { status: "cancelled" });
    await past(ws, 249, { done: now });
    expect(await failed(await post(key))).toEqual(planFull(50));
    vi.spyOn(billing, "ready", "get").mockReturnValue(false);
    expect(await failed(await post(key))).toEqual(planFull(50, ""));
    vi.spyOn(billing, "ready", "get").mockReturnValue(true);
    await past(ws, 1, { done: now });
    expect(await failed(await post(key))).toEqual(planFull(50, ""));
  });

  test("once payments are real no sample shop is sent to a larger plan", async () => {
    const { ws, key } = await keyed();
    await past(ws, 50, { done: now });
    expect(await failed(await post(key))).toEqual(planFull(50));
    liveKeys();
    expect(await failed(await post(key))).toEqual(planFull(50, ""));
  });

  test("Razorpay is asked only where the answer changes something, and no lock waits for it", async () => {
    const { ws, key } = await keyed();
    await subscribed(ws, over);
    await past(ws, 49, { done: now });
    // The 50th is taken on every plan.
    expect((await post(key)).status).toBe(201);
    expect(atRazorpay).not.toHaveBeenCalled();
    let free: unknown;
    razorpay = async () => {
      const { rows } = await owner.query(
        "select pg_try_advisory_lock(hashtext('samples:' || $1)) as free, pg_advisory_unlock_all()",
        [ws],
      );
      free = rows[0].free;
      return {};
    };
    expect((await post(key, { idempotency: "order-2" })).status).toBe(201);
    expect(atRazorpay).toHaveBeenCalledTimes(1);
    expect(free).toBe(true);
  });

  test("paid, and no knock came through: the 51st ticket is taken", async () => {
    const { ws, key } = await keyed();
    // As it was stored before anybody paid, and nobody came back to the page.
    const unpaid = { status: "created", end: null, checked: inDays(-1) };
    await subscribed(ws, unpaid);
    await past(ws, 50, { done: now });
    razorpay = () => ({});
    expect((await post(key)).status).toBe(201);
    expect(atRazorpay).toHaveBeenCalledTimes(1);
    // One that Razorpay still has as not paid changes nothing.
    const other = await keyed();
    await subscribed(other.ws, unpaid);
    await past(other.ws, 50, { done: now });
    razorpay = () => ({ status: "created", currentEnd: null });
    expect(await failed(await post(other.key))).toEqual(planFull(50));
  });

  test("Razorpay does not answer: Team holds, and the ticket is taken", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ws, key } = await keyed();
    await subscribed(ws, over);
    await past(ws, 60, { done: now });
    razorpay = () => {
      throw new BillingDown("Razorpay did not answer in 8 seconds");
    };
    expect((await post(key)).status).toBe(201);
    expect(atRazorpay).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledTimes(1);
  });

  test("the plan cannot be read: an error and never full, and the same request again is taken", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const { ws, key } = await keyed();
    await subscribed(ws);
    await past(ws, 60, { done: now });
    const plan = failOn('"subscription"');
    expect(await failed(await post(key))).toEqual(usual("internal"));
    plan.mockRestore();
    expect(log.mock.calls).toEqual([
      [expect.stringContaining("POST /api/v1/tickets")],
    ]);
    expect(await casesOf(ws)).toHaveLength(60);
    const again = await post(key);
    expect(again.status).toBe(201);
    expect(again.headers.get("idempotent-replayed")).toBeNull();
    expect(await casesOf(ws)).toHaveLength(61);
  });
});

test("a shop closed while its ticket comes in is an error, not a case that is not there", async () => {
  const { ws, key } = await keyed({ guest: true });
  vi.mocked(start).mockImplementationOnce((async () => {
    await owner.query("delete from auth.organization where id = $1", [ws]);
    return { runId: "wrun_closed" };
  }) as unknown as typeof start);
  expect(await failed(await post(key))).toEqual(usual("internal"));
  // What it is told to do then ends there.
  expect(await failed(await post(key))).toEqual(usual("bad_key"));
});

test("a case that is nowhere is not_found, a NUL in its id too", async () => {
  const { key } = await keyed();
  for (const id of ["case_nothing", "case\0"])
    expect(await failed(await read(key, id))).toEqual(usual("not_found"));
});

test("a key reads every ticket sent with a key of its shop, and no other case", async () => {
  const { ws, member, key } = await keyed();
  const { id } = await (await post(key)).json();
  const second = await makeKey(member, "Office");
  if (typeof second === "string") throw new Error(second);
  expect((await read(second.key, id)).status).toBe(200);

  // As a sample is opened: the shop's own, and nobody sent it.
  const sample = await withWorkspace(ws, async (tx) => {
    const caseId = await openCase(tx, {
      fromEmail: ticket.from,
      subject: ticket.subject,
      message: ticket.message,
    });
    await openAsk(tx, {
      caseId,
      proposalId: null,
      rule: "over_limit",
      question: "Shall I refund the hat?",
      found: [],
      wouldDo: "",
    });
    return caseId;
  });
  const [theirs, nowhere] = await Promise.all(
    [sample, "case_nothing"].map(async (id) => {
      const res = await read(key, id);
      return [res.status, [...res.headers], await res.text()];
    }),
  );
  expect(theirs).toEqual(nowhere);
  expect(nowhere).toEqual([
    404,
    expect.anything(),
    '{"error":"not_found","message":"No ticket sent with a key has this id."}',
  ]);
});

test("the 61st request of a minute is told how long to wait", async () => {
  const { ws, key } = await keyed();
  for (let i = 0; i < 60; i++) expect((await read(key, "no")).status).toBe(404);
  const res = await post(key);
  const wait = Number(res.headers.get("retry-after"));
  expect(wait).toBeGreaterThan(0);
  expect(wait).toBeLessThanOrEqual(60);
  expect(await failed(res)).toEqual(usual("too_many_requests"));
  expect(await casesOf(ws)).toEqual([]);
  // One after the other, they take most of the usual 20 seconds.
}, 60_000);

test("an error inside is a plain sentence, and a log line without what was sent", async () => {
  const { key } = await keyed();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  // As Drizzle throws: the query's parameters around the reason.
  vi.mocked(start).mockRejectedValueOnce(
    new Error(`Failed query, params: ${ticket.from},${ticket.message}`, {
      cause: new Error("connection lost"),
    }),
  );
  expect(await failed(await post(key))).toEqual(usual("internal"));
  expect(log.mock.calls).toEqual([["POST /api/v1/tickets: connection lost"]]);
  // And the same again gets through.
  const again = await post(key);
  expect(again.status).toBe(201);
  expect(again.headers.get("idempotent-replayed")).toBe("true");
});

test("the log names the route, not what the caller put in the address", async () => {
  const { key } = await keyed();
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  failOn('from "cases"');
  expect(await failed(await read(key, "kim@example.com"))).toEqual(
    usual("internal"),
  );
  expect(log.mock.calls).toEqual([["GET /api/v1/cases: connection lost"]]);
});

describe("what came of a ticket", () => {
  async function sent() {
    const who = await keyed();
    const { id } = await (await post(who.key)).json();
    const now = async () => {
      const text = await (await read(who.key, id)).text();
      expect(text).not.toContain(ticket.from);
      expect(text).not.toContain("SECRET-WORDS");
      return JSON.parse(text);
    };
    return { ...who, id: id as string, now };
  }
  const reply = "We have refunded your hat.";
  const draft = (ws: string, id: string) =>
    withWorkspace(ws, (tx) =>
      saveProposal(
        tx,
        id,
        {
          action: "refund",
          orderNumber: 10001,
          lines: [{ lineId: "o1-hat", quantity: 1 }],
          amountCents: 2400,
          clauses: ["4.1"],
          reply,
        },
        "agent",
      ),
    );
  const ask = (ws: string, id: string, question: string, proposalId?: string) =>
    withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: id,
        proposalId: proposalId ?? null,
        rule: "over_limit",
        question,
        found: [],
        wouldDo: "",
      }),
    );

  /** Answers an ask, and nothing else: its case stays as it is. */
  const decide = (ws: string, askId: string, choice: "approve" | "decline") =>
    withWorkspace(ws, (tx) =>
      tx
        .insert(decisions)
        .values({ workspaceId: ws, askId, choice, userId: "u1" }),
    );

  test("while it waits: the open question, and no action or reply of a draft", async () => {
    const { ws, id, now } = await sent();
    const { id: proposalId } = await draft(ws, id);
    const earlier = await ask(ws, id, "Was it answered?", proposalId);
    await decide(ws, earlier.id, "approve");
    await ask(ws, id, "Shall I refund the hat?", proposalId);
    expect(await now()).toMatchObject({
      state: "waiting",
      action: null,
      reply: null,
      question: {
        text: "Shall I refund the hat?",
        askedAt: expect.stringMatching(/Z$/),
      },
    });
  });

  test("a question that was put again is not shown once the newer one is answered", async () => {
    const { ws, id, now } = await sent();
    // The order changed, so this one never gets an answer.
    await ask(ws, id, "Shall I refund the hat?");
    const newer = await ask(ws, id, "Shall I refund the stove?");
    expect((await now()).question.text).toBe("Shall I refund the stove?");
    // Declined, and the case is parked again before its next question is there.
    await decide(ws, newer.id, "decline");
    expect(await now()).toMatchObject({ state: "waiting", question: null });
  });

  test("a question is there only while the case waits", async () => {
    const { ws, id, now } = await sent();
    await ask(ws, id, "Shall I?");
    await owner.query(
      "update cases set state = 'taken_over' where workspace_id = $1",
      [ws],
    );
    expect(await now()).toMatchObject({
      state: "taken_over",
      question: null,
    });
  });

  test("an answer given while it is read does not leave it waiting with no question", async () => {
    const { ws, id, now } = await sent();
    const { id: askId } = await ask(ws, id, "Shall I?");
    // A person answers as soon as the case has been read.
    onceAfter('from "cases"', async () => {
      await owner.query(
        "insert into decisions (workspace_id, ask_id, choice, user_id) values ($1, $2, 'approve', 'u1')",
        [ws, askId],
      );
      await owner.query(
        "update cases set state = 'working' where workspace_id = $1",
        [ws],
      );
    });
    expect(await now()).toMatchObject({
      state: "waiting",
      question: { text: "Shall I?" },
    });
  });

  test("closed: what the shop did and the reply, and no question", async () => {
    const { ws, id, now } = await sent();
    const { id: proposalId } = await draft(ws, id);
    await ask(ws, id, "Shall I?", proposalId);
    // As a person's approval leaves it.
    await owner.query(
      "update cases set state = 'working' where workspace_id = $1",
      [ws],
    );
    expect(await execute(ws, proposalId)).toBe("done");
    expect(await now()).toMatchObject({
      state: "closed",
      action: {
        type: "refund",
        orderNumber: 10001,
        amountCents: 2400,
        currency: "USD",
      },
      reply,
      question: null,
    });
  });
});
