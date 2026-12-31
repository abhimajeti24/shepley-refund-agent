import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import Anthropic from "@anthropic-ai/sdk";
import { afterAll, afterEach, describe, expect, test, vi } from "vitest";
import { readCase } from "@/agent/cases";
import { limitsMicros } from "@/agent/cost";
import { metered, NoAllowance } from "@/agent/metered";
import { type ModelClient, runCase } from "@/agent/run";
import { runCrew } from "@/crew/run";
import { withWorkspace } from "@/db/client";
import type { Proposal } from "@/shop/actions";
import { owner } from "./helpers/db";
import { calls, fails, message, scripted, type Turn } from "./helpers/model";
import { now, shop } from "./helpers/shop";

// One limit is for all shops there are, so this file has a database of its own,
// set before the app reads where its database is.
const own = await vi.hoisted(async () => {
  const own = await (await import("./helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  return own;
});

// The real library, and a stand-in for the API on this computer.
let asked = 0;
let reply: (res: ServerResponse) => unknown = () => {};
const server = createServer((req, res) => {
  asked++;
  req.resume().on("end", () => reply(res));
});
// The side that asks closes a resting connection first: see shopify-stand-in.ts.
server.keepAliveTimeout = 0;
await new Promise<void>((up) => server.listen(0, "127.0.0.1", up));
const real = (baseURL: string, fetch?: typeof globalThis.fetch) =>
  new Anthropic({ apiKey: "made-up", baseURL, maxRetries: 0, fetch });
const client = metered(
  real(`http://127.0.0.1:${(server.address() as AddressInfo).port}`),
  "a",
);

type Body = Anthropic.MessageCreateParamsNonStreaming;
const body = (text = "Hi", model = "claude-sonnet-5-5"): Body => ({
  model,
  max_tokens: 100,
  messages: [{ role: "user", content: text }],
});
/** A token for each byte at $2.50 a million, and 100 for the answer at $10. */
const most = (b: Body) =>
  Math.ceil(Buffer.byteLength(JSON.stringify(b)) * 2.5 + 1000);
const answer = (change: object = {}) =>
  JSON.stringify({
    type: "message",
    role: "assistant",
    model: "claude-sonnet-5-5",
    content: [{ type: "text", text: "Hello" }],
    stop_reason: "end_turn",
    // $2 a million in, $10 a million out: 70 micros.
    usage: { input_tokens: 10, output_tokens: 5 },
    ...change,
  });
const says = (status: number, text: string) => (res: ServerResponse) =>
  res.writeHead(status, { "content-type": "application/json" }).end(text);

/** What is booked for each month, of all shops. */
const booked = async () => {
  const { rows } = await owner.query<{ month: string; micros: number }>(
    "select month, sum(booked_micros)::float8 micros from ai_months group by month",
  );
  return Object.fromEntries(rows.map((r) => [r.month, r.micros]));
};
const thisMonth = () => new Date().toISOString().slice(0, 7);
const set = (workspaceId: string, micros: number) =>
  owner.query("insert into ai_months values ($1, $2, $3)", [
    workspaceId,
    thisMonth(),
    micros,
  ]);

afterEach(async () => {
  asked = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
  await owner.query("truncate ai_months, site_stop");
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await owner.end();
  await own.drop();
});

describe("a call that is answered", () => {
  test("the most is booked before it is sent, and then what it cost", async () => {
    let before = {};
    // Seen from another connection, so a crash now would leave it there.
    reply = async (res) => {
      before = await booked();
      says(200, answer())(res);
    };
    const got = await client.messages.create(body());
    expect(got.content).toEqual([{ type: "text", text: "Hello" }]);
    expect(before).toEqual({ [thisMonth()]: most(body()) });
    expect(await booked()).toEqual({ [thisMonth()]: 70 });
  });

  test("a byte counts as a token, as one letter can be more than one", async () => {
    reply = (res) => res.destroy();
    const costs = async (text: string) => {
      await owner.query("truncate ai_months");
      await expect(client.messages.create(body(text))).rejects.toThrow();
      return (await booked())[thisMonth()];
    };
    const none = await costs("");
    expect((await costs("a".repeat(100))) - none).toBe(250);
    expect((await costs("न".repeat(100))) - none).toBe(750);
    expect((await costs("🧢".repeat(100))) - none).toBe(1000);
  });

  test("a long prompt for Haiku is booked at its dearer price", async () => {
    reply = (res) => res.destroy();
    const costs = async (bytes: number) => {
      await owner.query("truncate ai_months");
      const empty = JSON.stringify(body("", "claude-haiku-5-5")).length;
      const long = body("a".repeat(bytes - empty), "claude-haiku-5-5");
      await expect(client.messages.create(long)).rejects.toThrow();
      return (await booked())[thisMonth()];
    };
    // $0.125 a million to write the cache, and 100 tokens at $0.50.
    expect(await costs(100_000)).toBe(12_550);
    expect(await costs(100_001)).toBe(5 * 12_551);
  });

  test("a dearer answer than was booked is added, above the limit too", async () => {
    await set("a", limitsMicros.shop - most(body()));
    reply = says(
      200,
      answer({ usage: { input_tokens: 0, output_tokens: 1000 } }),
    );
    await client.messages.create(body());
    expect(await booked()).toEqual({
      [thisMonth()]: limitsMicros.shop - most(body()) + 10_000,
    });
  });

  test("it is settled in the month it was booked in", async () => {
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2027-01-31T23:59:59Z"),
    });
    reply = (res) => {
      vi.setSystemTime(new Date("2027-02-01T00:00:01Z"));
      says(200, answer())(res);
    };
    await client.messages.create(body());
    expect(await booked()).toEqual({ "2027-01": 70 });
  });

  test("without usage it stays booked", async () => {
    for (const change of [{}, { stop_reason: "refusal" }]) {
      await owner.query("truncate ai_months");
      reply = says(200, answer({ ...change, usage: undefined }));
      await expect(client.messages.create(body())).rejects.toThrow("usage");
      expect(await booked()).toEqual({ [thisMonth()]: most(body()) });
    }
  });

  test("a refusal by the model costs what its usage says", async () => {
    reply = says(200, answer({ stop_reason: "refusal" }));
    expect((await client.messages.create(body())).stop_reason).toBe("refusal");
    expect(await booked()).toEqual({ [thisMonth()]: 70 });
  });

  test("the answer still comes when it cannot be settled", async () => {
    const logged = vi.spyOn(console, "error").mockReturnValue();
    reply = async (res) => {
      await owner.query("revoke update on ai_months from shepley_auth");
      says(200, answer())(res);
    };
    try {
      expect(await client.messages.create(body())).toMatchObject({
        stop_reason: "end_turn",
      });
    } finally {
      await owner.query("grant update on ai_months to shepley_auth");
    }
    expect(await booked()).toEqual({ [thisMonth()]: most(body()) });
    expect(logged.mock.calls).toEqual([
      ["settle: permission denied for table ai_months"],
    ]);
  });
});

describe("a call that fails", () => {
  const error = JSON.stringify({ type: "error", error: { type: "made_up" } });

  test.each([
    400, 401, 413, 429, 499, 529,
  ])("a %i was not worked on, so all of it is given back", async (status) => {
    reply = says(status, error);
    await expect(client.messages.create(body())).rejects.toMatchObject({
      status,
    });
    expect(await booked()).toEqual({ [thisMonth()]: 0 });
  });

  test.each([500, 502, 503, 504])("a %i stays booked", async (status) => {
    reply = says(status, error);
    await expect(client.messages.create(body())).rejects.toMatchObject({
      status,
    });
    expect(await booked()).toEqual({ [thisMonth()]: most(body()) });
  });

  test("each try is booked", async () => {
    reply = says(500, error);
    for (let i = 0; i < 3; i++)
      await expect(client.messages.create(body())).rejects.toThrow();
    expect(asked).toBe(3);
    expect(await booked()).toEqual({ [thisMonth()]: 3 * most(body()) });
  });

  test.each([
    ["the connection is lost", (res: ServerResponse) => res.destroy()],
    [
      "the answer is cut off",
      (res: ServerResponse) => {
        res.writeHead(200, { "content-length": 1000 }).write("{");
        setTimeout(() => res.destroy(), 50);
      },
    ],
  ])("%s, and it stays booked", async (_, broken) => {
    reply = broken;
    await expect(client.messages.create(body())).rejects.toThrow();
    expect(await booked()).toEqual({ [thisMonth()]: most(body()) });
  });

  // It can be an answer that was already written, and nobody says it is free.
  test.each([
    [400, "Output blocked by content filtering policy", 1],
    [400, "output blocked by Content Filtering Policy.", 1],
    [400, "max_tokens: Field required", 0],
    [403, "Output blocked by content filtering policy", 0],
  ])("a %i that says: %s", async (status, words, stays) => {
    reply = says(
      status,
      JSON.stringify({
        type: "error",
        error: { type: "invalid_request_error", message: words },
      }),
    );
    await expect(client.messages.create(body())).rejects.toMatchObject({
      status,
    });
    expect(await booked()).toEqual({ [thisMonth()]: stays * most(body()) });
  });

  test("a server that nobody could reach: all of it is given back", async () => {
    // A port that was free a moment ago.
    const gone = createServer();
    await new Promise<void>((up) => gone.listen(0, "127.0.0.1", up));
    const { port } = gone.address() as AddressInfo;
    await new Promise((down) => gone.close(down));
    const refused = metered(real(`http://127.0.0.1:${port}`), "a");
    await expect(refused.messages.create(body())).rejects.toBeInstanceOf(
      Anthropic.APIConnectionError,
    );
    expect(await booked()).toEqual({ [thisMonth()]: 0 });
  });

  // As Node's fetch throws them. With more than one address it tries each, and
  // the error that holds them all has the code of the first.
  const failed = (cause?: unknown) => new TypeError("fetch failed", { cause });
  const coded = (code: string, cause?: unknown) =>
    Object.assign(new Error("made up", { cause }), { code });
  const several = (...codes: string[]) =>
    Object.assign(new AggregateError(codes.map((code) => coded(code))), {
      code: codes[0],
    });
  const REFUSED = "ECONNREFUSED";
  test.each([
    ["the name is not found", failed(coded("ENOTFOUND")), 0],
    ["the name is not found now", failed(coded("EAI_AGAIN")), 0],
    ["every address refuses", failed(several(REFUSED, REFUSED)), 0],
    ["one refuses, one times out", failed(several(REFUSED, "ETIMEDOUT")), 1],
    ["it holds no reason", failed(several()), 1],
    ["there is no cause", failed(), 1],
    ["the connection is reset", failed(coded("ECONNRESET")), 1],
    ["the socket closed", failed(coded("UND_ERR_SOCKET", coded(REFUSED))), 1],
    ["it takes too long", failed(coded("UND_ERR_HEADERS_TIMEOUT")), 1],
  ])("%s", async (_, error, stays) => {
    const fetch = vi.fn(async () => {
      throw error;
    });
    const broken = metered(real("http://127.0.0.1:1", fetch), "a");
    await expect(broken.messages.create(body())).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(await booked()).toEqual({ [thisMonth()]: stays * most(body()) });
  });

  test("the time ran out while it was booked: nothing is sent, all is given back", async () => {
    const reason = new Error("out of time");
    await expect(
      client.messages.create(body(), { signal: AbortSignal.abort(reason) }),
    ).rejects.toBe(reason);
    expect(asked).toBe(0);
    expect(await booked()).toEqual({ [thisMonth()]: 0 });
  });

  test("an abort stays booked, and is passed on as it came", async () => {
    const stop = new AbortController();
    reply = () => stop.abort();
    await expect(
      client.messages.create(body(), { signal: stop.signal }),
    ).rejects.toBeInstanceOf(Anthropic.APIUserAbortError);
    expect(await booked()).toEqual({ [thisMonth()]: most(body()) });
  });
});

describe("a call that may not be made", () => {
  test.each([
    ["shop_full", () => set("a", limitsMicros.shop)],
    ["site_full", () => set("b", limitsMicros.site)],
    [
      "stopped",
      () => owner.query("insert into site_stop (stopped_at) values (now())"),
    ],
  ] as const)("%s: nothing is sent or booked", async (why, given) => {
    await given();
    const before = await booked();
    const refused = client.messages.create(body());
    await expect(refused).rejects.toBeInstanceOf(NoAllowance);
    await expect(refused).rejects.toMatchObject({ why });
    expect(asked).toBe(0);
    expect(await booked()).toEqual(before);
  });

  test("a stop holds from the next call on", async () => {
    reply = async (res) => {
      await owner.query("insert into site_stop (stopped_at) values (now())");
      says(200, answer())(res);
    };
    await client.messages.create(body());
    await expect(client.messages.create(body())).rejects.toMatchObject({
      why: "stopped",
    });
    expect(asked).toBe(1);
  });

  test("a model without a price is asked nothing", async () => {
    await expect(
      client.messages.create(body("Hi", "claude-nope")),
    ).rejects.toThrow("price");
    expect(asked).toBe(0);
    expect(await booked()).toEqual({});
  });
});

describe("the crew passes it on", () => {
  const answers = (value: unknown): Turn =>
    message([{ type: "text", text: JSON.stringify(value) }], "end_turn");
  const refund: Proposal = {
    action: "refund",
    orderNumber: 10001,
    lines: [{ lineId: "o1-hat", quantity: 1 }],
    amountCents: 2400,
    clauses: ["4.1"],
    reply: "Your refund is on its way.",
  };
  const found = { status: "done", findings: [], unknowns: [] };
  /** Every place in the crew that calls a model, once. */
  const happy: [string, Turn][] = [
    [
      "Intake",
      answers({
        intent: "damaged_or_wrong",
        orderNumbers: [10001],
        claims: ["The hat arrived torn."],
        requestedOutcome: "refund",
        steering: { flagged: false, passage: null },
      }),
    ],
    [
      "the Supervisor",
      calls("records", { goal: "What was in it?", orderNumbers: [10001] }),
    ],
    ["Records", answers(found)],
    ["the Supervisor again", calls("policy", { goal: "Which clause?" })],
    ["Policy", answers(found)],
    [
      "the Supervisor at the draft",
      calls("draft", { goal: "Refund the hat.", open: null, answers: [] }),
    ],
    ["the Resolver", answers(refund)],
    ["the Checker", answers({ agree: true, problem: null })],
  ];
  const turns = happy.map(([, turn]) => turn);
  const crew = (workspaceId: string, client: ModelClient) =>
    runCrew({ workspaceId, caseId: "case1", now, client });
  const read = async (ws: string) => {
    const c = await withWorkspace(ws, (tx) => readCase(tx, "case1"));
    const count = (kind: string) =>
      c.events.filter((e) => e.kind === kind).length;
    return {
      state: c.state,
      ask: c.ask,
      turns: count("model_turn"),
      outcomes: count("outcome"),
    };
  };
  const untouched = { state: "working", ask: null, outcomes: 0 };

  test.each(
    happy.map(([who], at) => [who, at] as const),
  )("from %s, and goes on there once there is room", async (_, at) => {
    const ws = await shop();
    const none = new NoAllowance("shop_full");
    const full = scripted(...turns.slice(0, at), fails(none));
    await expect(crew(ws, full)).rejects.toBe(none);
    expect(full.requests).toHaveLength(at + 1);
    expect(await read(ws)).toEqual({ ...untouched, turns: at });

    const rest = scripted(...turns.slice(at));
    expect(await crew(ws, rest)).toMatchObject({
      state: "working",
      gaveUp: null,
      proposalId: expect.any(String),
    });
    expect(rest.requests).toHaveLength(turns.length - at);
  });

  test("from the single agent too", async () => {
    const ws = await shop();
    const none = new NoAllowance("stopped");
    const full = scripted(
      calls("get_order", { orderNumber: 10001 }),
      fails(none),
    );
    await expect(
      runCase({
        workspaceId: ws,
        caseId: "case1",
        now,
        client: full,
        model: "claude-opus-5-5",
        effort: "medium",
      }),
    ).rejects.toBe(none);
    expect(full.requests).toHaveLength(2);
    expect(await read(ws)).toEqual({ ...untouched, turns: 1 });
  });

  test("a limit that is reached in the middle ends it before the next call", async () => {
    const ws = await shop();
    const model = scripted(
      async (...asked) => {
        await set("another", limitsMicros.site);
        return turns[0](...asked);
      },
      ...turns.slice(1),
    );
    await expect(crew(ws, metered(model, ws))).rejects.toMatchObject({
      why: "site_full",
    });
    expect(model.requests).toHaveLength(1);
    expect(await read(ws)).toEqual({ ...untouched, turns: 1 });
  });
});
