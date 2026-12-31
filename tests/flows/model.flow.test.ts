import { inspect } from "node:util";
import { zstdDecompressSync } from "node:zlib";
import { desc, eq } from "drizzle-orm";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { getWorld } from "workflow/runtime";
import { openCase } from "@/agent/cases";
import { limitsMicros } from "@/agent/cost";
import type { Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import { asks, caseEvents, cases } from "@/db/schema";
import { answerAsk, startCase } from "@/flows/start";
import { refundAtShopify } from "../../e2e/shopify-stand-in";
import { crew, drafts, looks } from "../helpers/crew";
import { bareWorkspace, owner } from "../helpers/db";
import { book, booked, onTeam } from "../helpers/model-server";
import { amount, plain } from "../helpers/shopify";

// One limit is for all shops there are, so this gets a database of its own. The
// steps run in this process and read the same settings, so they ask the
// stand-in for the model on this computer.
const { own, model, shopify } = await vi.hoisted(async () => {
  const own = await (await import("../helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { startModel } = await import("../helpers/model-server");
  const { startShopify } = await import("../helpers/shopify");
  return { own, model: await startModel(), shopify: await startShopify() };
});
beforeEach(() => {
  model.asked = [];
  model.replies = [];
});
afterAll(async () => {
  model.close();
  shopify.close();
  await owner.end();
  await own.drop();
});

/** Starts a ticket here, and gives what a test does with it. */
async function ticket(member: Member, first: () => void = () => {}) {
  const { workspaceId } = member;
  const caseId = await withWorkspace(workspaceId, (tx) =>
    openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message: "My hat came torn.",
    }),
  );
  first();
  const { runId } = await startCase(workspaceId, caseId, true);
  return {
    runId,
    no: (askId: string) =>
      answerAsk(member, askId, { choice: "decline", reason: "Try again." }),
    /** The question that waits, once there is one that is not `before`. */
    asked: (before?: string, timeout = 40_000) =>
      vi.waitFor(
        () =>
          withWorkspace(workspaceId, async (tx) => {
            const [c] = await tx
              .select({ state: cases.state })
              .from(cases)
              .where(eq(cases.id, caseId));
            const [ask] = await tx
              .select()
              .from(asks)
              .where(eq(asks.caseId, caseId))
              .orderBy(desc(asks.createdAt))
              .limit(1);
            expect(c.state).toBe("waiting");
            expect(ask?.id).toBeDefined();
            expect(ask.id).not.toBe(before);
            return ask;
          }),
        { timeout, interval: 100 },
      ),
    turns: () =>
      withWorkspace(workspaceId, (tx) =>
        tx.$count(caseEvents, eq(caseEvents.kind, "model_turn")),
      ),
  };
}
/** A connected store with one order. */
async function store() {
  const { admin, it } = await shopify.ready();
  const order = plain();
  it.orders = [order];
  return { admin, order, it };
}
const USED_UP = {
  rule: "no_allowance",
  question:
    "The month's AI was used up when this case needed it, so this one is yours.",
  proposalId: null,
};
/** Long enough for all tries of a step that waits for nothing. */
const quiet = () => new Promise((r) => setTimeout(r, 6_000));

test("a shop that pays: the crew works its ticket, and at the limit the next one goes to a person", async () => {
  const { admin } = await store();
  await onTeam(admin.workspaceId);
  model.replies = crew();
  const first = await (await ticket(admin)).asked();
  expect(first).toMatchObject({ rule: "real_shop" });
  expect(first.proposalId).not.toBeNull();
  expect(model.asked).toHaveLength(crew().length);
  // The name that Shopify gave when the store was connected.
  for (const { system } of model.asked)
    expect(JSON.stringify(system)).toContain(
      " Example Store, an online shop that sells in US dollars",
    );
  // What the four turns cost, and not the most they could have.
  const spent = await booked(admin.workspaceId);
  expect(spent).toBeGreaterThan(0);
  expect(spent).toBeLessThan(15_000);

  await book(admin.workspaceId, limitsMicros.shop);
  const next = await (await ticket(admin)).asked();
  expect(next).toMatchObject({ ...USED_UP, found: [] });
  expect(model.asked).toHaveLength(crew().length);
});

test("a Sandbox shop's ticket goes to a person, with a store or without one", async () => {
  const { admin } = await store();
  expect(await (await ticket(admin)).asked()).toMatchObject({
    rule: "no_allowance",
    question:
      "This shop's plan had no AI when this case needed it, so this one is yours.",
  });
  const sample: Member = {
    workspaceId: await bareWorkspace(),
    userId: "u1",
    role: "admin",
  };
  expect(await (await ticket(sample)).asked()).toMatchObject({
    rule: "model_unavailable",
    question: "No model is connected here, so this one is yours.",
  });
  expect(model.asked).toEqual([]);
});

test("a limit in the middle of a case is met once, and only a person's no goes on", async () => {
  const { admin } = await store();
  await onTeam(admin.workspaceId);
  const [intake, ...rest] = crew();
  model.replies = [
    async () => {
      await book(admin.workspaceId, limitsMicros.shop);
      return intake;
    },
    ...rest,
  ];
  const t = await ticket(admin);
  const held = await t.asked();
  expect(held).toMatchObject(USED_UP);
  await quiet();
  expect((await t.asked()).id).toBe(held.id);
  expect(model.asked).toHaveLength(1);

  // As when a new month begins.
  await book(admin.workspaceId, 0);
  expect(await t.no(held.id)).toEqual({ ok: true });
  expect(await t.asked(held.id)).toMatchObject({ rule: "real_shop" });
  // Each turn was asked for, and paid, once.
  expect(model.asked).toHaveLength(crew().length);
  expect(await t.turns()).toBe(crew().length);
});

test("staff refund before a no, and the step breaks twice: each next try sends the same bytes, whatever changed since", async () => {
  const { admin, order, it } = await store();
  it.orders.push(plain(1008), plain(1009));
  await onTeam(admin.workspaceId);
  const total = (text: string) => {
    order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    order.totalRefundedSet = amount(text);
  };
  /** Not one to wait for, so the step comes again at once. */
  const breaks = (text: string) => () => {
    total(text);
    return 400;
  };
  const [intake, ...draft] = crew();
  const [supervisor, resolver, checker] = drafts();
  model.replies = [
    intake,
    ...looks([1007, 1008, 1009]),
    ...draft,
    breaks("30.00"),
    ...looks([1008]),
    supervisor,
    resolver,
    breaks("40.00"),
    checker,
  ];
  const t = await ticket(admin);
  const first = await t.asked();
  total("23.33");
  expect(await t.no(first.id)).toEqual({ ok: true });
  const second = await t.asked(first.id);
  expect(second.proposalId).not.toBeNull();
  // What came later is on the question.
  expect(second.facts).toMatchObject({ refundedCents: 4000 });
  const [broken, again, , , , brokenCheck, check, ...rest] =
    model.asked.slice(6);
  expect(rest).toEqual([]);
  expect(JSON.stringify(again)).toBe(JSON.stringify(broken));
  expect(JSON.stringify(check)).toBe(JSON.stringify(brokenCheck));
  const mayHave = (n: number) =>
    `Order ${n} may have changed since you read it. Read it again before you draft.`;
  expect(again.messages.slice(-2)).toEqual([
    {
      role: "user",
      content: [
        expect.objectContaining({
          type: "tool_result",
          content: "A person at the shop answered instead: Try again.",
        }),
      ],
    },
    {
      role: "user",
      content: `Since you read order 1007, this changed:\n$23.33 more was refunded.\n\n${mayHave(1008)}\n\n${mayHave(1009)}`,
    },
  ]);
  const sent = String(check.messages[0].content);
  expect(sent).toContain("After the reading above: $23.33 more was refunded.");
  expect(sent).toContain(mayHave(1009));
  // It was read again.
  expect(sent).not.toContain(mayHave(1008));
});

test("a refund after the message, and the step breaks: the next try sends the same bytes, whatever staff refunded since", async () => {
  const { admin, order } = await store();
  await onTeam(admin.workspaceId);
  const refunds = (id: number, cents: string, total: string) => {
    const made = refundAtShopify(id, cents);
    // A second ahead, as the clock here can be behind the database's, which says
    // when the customer wrote.
    made.processedAt = new Date(Date.now() + 1_000).toISOString();
    order.refunds.push(made as (typeof order.refunds)[number]);
    order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    order.totalRefundedSet = amount(total);
  };
  /** Not one to wait for, so the step comes again at once. */
  const breaks = () => {
    refunds(900 + order.refunds.length, "5.00", "28.33");
    return 400;
  };
  const [intake, supervisor, resolver, checker] = crew();
  const [look, found] = looks([1007]);
  model.replies = [
    // After the message, and before anything is read.
    intake,
    look,
    found,
    breaks,
    supervisor,
    resolver,
    () => 400,
    checker,
  ];
  const t = await ticket(admin, () => refunds(900, "23.33", "23.33"));
  await t.asked();
  const [broken, again, , brokenCheck, check, ...rest] = model.asked.slice(3);
  expect(rest).toEqual([]);
  // The database sorts the keys of the model's own turn. What we say is the same.
  expect(again).toEqual(broken);
  expect(JSON.stringify(again.messages.at(-1))).toBe(
    JSON.stringify(broken.messages.at(-1)),
  );
  expect(JSON.stringify(check)).toBe(JSON.stringify(brokenCheck));
  const ours =
    "$23.33 of order 1007 was refunded after the customer wrote, so it can be what this message asked for.";
  expect(JSON.stringify(again.messages.at(-1))).toContain(ours);
  expect(String(check.messages[0].content)).toContain(ours);
});

/** What the library stored, as text. It packs what is long, and says so in the first four letters. */
const unpacked = (bytes: Uint8Array) => {
  const stored = Buffer.from(bytes);
  return `${stored.subarray(0, 4)}` === "zstd"
    ? zstdDecompressSync(stored.subarray(4)).toString()
    : stored.toString();
};
/** What the run stored of every try of a step that failed. */
async function failures(runId: string): Promise<string[]> {
  const { data } = await (await getWorld()).events.list({
    runId,
    resolveData: "all",
  });
  return data.flatMap((e) =>
    e.eventType === "step_retrying" || e.eventType === "step_failed"
      ? unpacked(e.eventData.error as Uint8Array)
      : [],
  );
}
/** All that the host has of a run: itself, its steps, its events and its hooks. */
async function everything(runId: string): Promise<string> {
  const { runs, steps, events, hooks } = await getWorld();
  const pagination = { limit: 1000 };
  const all = await Promise.all([
    runs.get(runId, { resolveData: "all" }),
    steps.list({ runId, resolveData: "all", pagination }),
    events.list({ runId, resolveData: "all", pagination }),
    hooks.list({ runId, resolveData: "all", pagination }),
  ]);
  for (const part of all.slice(1))
    expect(part).toHaveProperty("hasMore", false);
  return JSON.stringify(all, (_, value) =>
    value instanceof Uint8Array ? unpacked(value) : value,
  );
}

test.each([
  ...[400, 401, 403, 404, 413].map((status) => ({
    status,
    body: JSON.stringify({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "messages.0: My daughter Wren cried over the hat",
        details: { error_code: "Wren" },
      },
      request_id: "Wren",
    }),
    said: `The model could not be asked: ${status}`,
  })),
  // The error of JSON.parse quotes what it could not read.
  {
    status: 200,
    body: "Wren cried",
    said: "The model's answer could not be read",
  },
])("what the provider says beside a $status is in no store and no log, and a person has the case", async ({
  said,
  ...answer
}) => {
  const log = (["error", "warn", "log", "info"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  const { admin } = await store();
  await onTeam(admin.workspaceId);
  model.replies = Array.from({ length: 10 }, () => answer);
  const t = await ticket(admin);
  expect(await t.asked()).toMatchObject({ rule: "broken", found: [] });
  // The first try and the step's three more, as before.
  expect(model.asked).toHaveLength(4);
  const stored = await failures(t.runId);
  expect(stored).toHaveLength(4);
  for (const error of stored) expect(error).toContain(said);
  const all = await everything(t.runId);
  // It does look into what was stored.
  expect(all).toContain(said);
  expect(all).not.toMatch(/Wren|cried/);
  const printed = inspect(
    log.map((spy) => spy.mock.calls),
    { depth: 9 },
  );
  vi.restoreAllMocks();
  expect(printed).not.toMatch(/Wren|cried/);
  expect(printed).toContain("asking a model: ");
  const { rows } = await owner.query(
    `select (select coalesce(string_agg(e::text, ''), '') from case_events e where workspace_id = $1)
       || (select string_agg(a::text, '') from asks a where workspace_id = $1) as text`,
    [admin.workspaceId],
  );
  expect(rows[0].text).toContain("broken");
  expect(rows[0].text).not.toMatch(/Wren|cried/);
});

test("the name of a model we did not ask is in no store of the run and in no log", async () => {
  const log = (["error", "warn", "log", "info"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
  const { admin } = await store();
  await onTeam(admin.workspaceId);
  const [intake] = crew();
  model.replies = [{ ...intake, model: "Wren cried" }];
  const t = await ticket(admin);
  const ask = await t.asked();
  expect(ask).toMatchObject({ rule: "broken", found: [] });
  // The answer is paid for and kept with the case, so no try asks again. There
  // the name stands, for whoever has to find out which model it was.
  expect(model.asked).toHaveLength(1);
  expect(await t.turns()).toBe(1);
  const said = "but another model answered";
  const stored = await failures(t.runId);
  expect(stored).toHaveLength(4);
  for (const error of stored) expect(error).toContain(said);
  const all = await everything(t.runId);
  expect(all).toContain(said);
  const printed = inspect(
    log.map((spy) => spy.mock.calls),
    { depth: 9 },
  );
  vi.restoreAllMocks();
  for (const text of [all, printed, JSON.stringify(ask)])
    expect(text).not.toMatch(/Wren|cried/);
});

/** What no answer should be, and can be all the same. */
const malformed = [
  ["a text for its blocks", { content: "Wren cried" }],
  ["no blocks at all", { content: null }],
  ["a block that is none", { content: [null] }],
  [
    "a text that is none",
    { content: [{ type: "text", text: { toString: "Wren cried" } }] },
  ],
  ["a reason to stop that every object has", { stop_reason: "constructor" }],
] as const;
test.each(
  malformed.flatMap(([what, wrong]) => [
    ["Intake's answer", what, 0, wrong] as const,
    ["the Supervisor's answer", what, 1, wrong] as const,
  ]),
)("%s has %s: a person has the case, within seconds", async (_, __, at, wrong) => {
  const { admin } = await store();
  await onTeam(admin.workspaceId);
  const turns = crew();
  const bad = { ...turns[at], ...wrong } as unknown as (typeof turns)[0];
  model.replies = [
    ...turns.slice(0, at),
    ...Array.from({ length: 10 }, () => bad),
  ];
  const t = await ticket(admin);
  const ask = await t.asked(undefined, 20_000);
  // Asked for again a few times, and never without an end.
  expect(model.asked.length).toBeLessThanOrEqual(at + 4);
  expect(JSON.stringify(ask)).not.toMatch(/Wren|cried/);
  expect(await everything(t.runId)).not.toMatch(/Wren|cried/);
  // The case's page reads the blocks of each turn, and that person opens it.
  const { rows } = await owner.query(
    `select e.data->'content' as blocks from case_events e
     where workspace_id = $1 and kind = 'model_turn'`,
    [admin.workspaceId],
  );
  expect(rows).not.toHaveLength(0);
  for (const { blocks } of rows) {
    expect(blocks).toBeInstanceOf(Array);
    expect(blocks).not.toContain(null);
  }
});

/** Three waits of 30 seconds. */
const WAITS = { timeout: 170_000 };

test(
  "the model is away three times and back: the crew works, and nobody was asked",
  WAITS,
  async () => {
    const { admin } = await store();
    await onTeam(admin.workspaceId);
    const at: number[] = [];
    const now = () => at.push(Date.now());
    const [intake, ...rest] = crew();
    model.replies = [
      intake,
      ...([429, "lost", 529] as const).map((reply) => () => {
        now();
        return reply;
      }),
      () => {
        now();
        return rest[0];
      },
      ...rest.slice(1),
    ];
    const t = await ticket(admin);
    const ask = await t.asked(undefined, 150_000);
    expect(ask).toMatchObject({ rule: "real_shop" });
    for (const i of [1, 2, 3])
      expect(at[i] - at[i - 1]).toBeGreaterThan(29_000);
    // What was answered before was not asked again.
    expect(model.asked).toHaveLength(crew().length + 3);
    expect(await t.turns()).toBe(crew().length);
    expect(
      await withWorkspace(admin.workspaceId, (tx) => tx.$count(asks)),
    ).toBe(1);
  },
);

test(
  "the model is away for good: each try is booked and given back, and a person has the case",
  WAITS,
  async () => {
    const { admin } = await store();
    await onTeam(admin.workspaceId);
    const at = Date.now();
    const most: number[] = [];
    model.replies = Array.from({ length: 10 }, () => async () => {
      most.push(await booked(admin.workspaceId));
      return 529;
    });
    const t = await ticket(admin);
    expect(await t.asked(undefined, 150_000)).toMatchObject({
      rule: "broken",
      question: "I couldn't finish this one. What should happen?",
      found: [],
    });
    // The first try and the step's three more, and never two bookings at once.
    expect(most).toHaveLength(4);
    expect(most[0]).toBeGreaterThan(0);
    expect(new Set(most).size).toBe(1);
    expect(await booked(admin.workspaceId)).toBe(0);
    const stored = await failures(t.runId);
    expect(stored).toHaveLength(4);
    for (const error of stored) {
      // Four letters say how it is written. Then a list: every text, time and
      // object in it, each object with the names of its fields.
      const parts: unknown[] = JSON.parse(error.slice(4));
      const texts = parts.filter((part) => typeof part === "string");
      expect(texts).not.toHaveLength(0);
      // Nothing of the answer: each text is "Error" or our sentence, with what
      // the library says before it and the lines of code after it.
      for (const text of texts)
        expect(text).toMatch(
          /^(Error|(Step "\S+" failed after 3 retries: |(Retryable)?Error: )?The model could not be asked now(\n {4}at .+)*)$/,
        );
      // Not the status either: a number is the time to try again. That time and
      // a line of code may hold the digits of the status.
      for (const part of parts)
        if (typeof part === "number") expect(part).toBeGreaterThan(at);
        else if (typeof part === "object" && !Array.isArray(part))
          expect(["name", "message", "stack", "cause", "retryAfter"]).toEqual(
            expect.arrayContaining(Object.keys(part ?? {})),
          );
    }
    await quiet();
    expect(model.asked).toHaveLength(4);
  },
);
