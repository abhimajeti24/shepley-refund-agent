import { globSync, readFileSync } from "node:fs";
import { desc, eq } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { openCase } from "@/agent/cases";
import { limitsMicros } from "@/agent/cost";
import { modelFor } from "@/agent/who";
import { story } from "@/app/(app)/cases/[id]/story";
import { askMail } from "@/asks/mail";
import { askDetail } from "@/asks/queries";
import { askWords } from "@/asks/words";
import type { Member } from "@/auth/guard";
import { billing } from "@/billing/razorpay";
import { type Tx, withWorkspace } from "@/db/client";
import { asks, caseEvents, cases } from "@/db/schema";
import { caseFlow } from "@/flows/case";
import { answerAsk } from "@/flows/start";
import { env } from "@/lib/env";
import { person } from "./helpers/auth";
import { crew, drafts, reply } from "./helpers/crew";
import { bareWorkspace, owner } from "./helpers/db";
import { calls, message } from "./helpers/model";
import { book, booked, onTeam, teamEnds } from "./helpers/model-server";
import { shop as sampleShop } from "./helpers/shop";
import { plain } from "./helpers/shopify";

// The stop and one limit are for all shops there are, so this file has a
// database of its own, set before the app reads where its database is.
const { own, model, shopify } = await vi.hoisted(async () => {
  const own = await (await import("./helpers/own-database")).ownDatabase();
  Object.assign(process.env, own.urls);
  const { startModel } = await import("./helpers/model-server");
  const { startShopify } = await import("./helpers/shopify");
  return { own, model: await startModel(), shopify: await startShopify() };
});
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  resumeHook: vi.fn(async () => {}),
}));
// Without the workflow plugin a run and its steps are plain functions. Whoever
// is asked answers with the next of these, and in the end takes the case over.
let answers: ((askId: string) => Promise<unknown>)[] = [];
vi.mock("workflow", async (real) => ({
  ...(await real<typeof import("workflow")>()),
  sleep: async () => {},
  getStepMetadata: () => ({ attempt: 1 }),
  createHook: ({ token }: { token: string }) => ({
    getConflict: async () => null,
    dispose: () => {},
    // biome-ignore lint/suspicious/noThenProperty: a hook is awaited
    then: (done: (value: unknown) => void, failed: (e: unknown) => void) =>
      (answers.shift() ?? takeOver)(token.slice("ask:".length)).then(
        done,
        failed,
      ),
  }),
}));
let who: Member;
const takeOver = (askId: string) =>
  answerAsk(who, askId, { choice: "take_over" });
const no = (askId: string) =>
  answerAsk(who, askId, { choice: "decline", reason: "Try again." });

const stop = () =>
  owner.query("insert into site_stop (stopped_at) values (now())");
const read = vi.spyOn(billing, "read");
const { ready } = billing;
beforeEach(() => {
  read.mockReset();
  model.asked = [];
  model.replies = [];
  answers = [];
});
afterEach(async () => {
  env.LIVE_MODEL = "on";
  vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
  billing.ready = ready;
  await owner.query("truncate ai_months, site_stop");
});
afterAll(async () => {
  model.close();
  shopify.close();
  await owner.end();
  await own.drop();
});

const NONE = {
  rule: "model_unavailable",
  question: "No model is connected here, so this one is yours.",
};
const STOPPED = {
  rule: "ai_stopped",
  question:
    "Shepley's AI was stopped when this case came to it, so this one is yours.",
};
const NO_PLAN = {
  rule: "no_allowance",
  question: "This shop's plan has no AI, so this one is yours.",
};
const USED_UP = {
  rule: "no_allowance",
  question: "This month's AI is used up, so this one is yours.",
};

/** A connected store with Team, and a ticket of who placed its one order. */
async function paying() {
  const made = await shopify.ready();
  const { workspaceId, admin } = made;
  await onTeam(workspaceId);
  made.it.orders = [plain()];
  who = admin;
  const within = <T>(work: (tx: Tx) => Promise<T>) =>
    withWorkspace(workspaceId, work);
  const caseId = await within((tx) =>
    openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message: "My hat came torn.",
    }),
  );
  return {
    workspaceId,
    caseId,
    in: within,
    run: () => caseFlow(workspaceId, caseId),
    /** Every question so far, the newest first. */
    asked: () =>
      within((tx) => tx.select().from(asks).orderBy(desc(asks.createdAt))),
    turns: () =>
      within((tx) => tx.$count(caseEvents, eq(caseEvents.kind, "model_turn"))),
  };
}
const request = {
  model: "claude-sonnet-5-5",
  max_tokens: 100,
  messages: [{ role: "user" as const, content: "Hi" }],
};

describe("who gets a model", () => {
  test("a connected store with Team, and what it asks is booked", async () => {
    const { workspaceId } = await paying();
    const client = await modelFor(workspaceId);
    if ("rule" in client) throw new Error(client.rule);
    let before = 0;
    const [said] = crew();
    model.replies = [
      async () => {
        before = await booked(workspaceId);
        return said;
      },
    ];
    await client.messages.create(request);
    expect(before).toBeGreaterThan(1000);
    // 1,000 tokens at $2 a million, and 100 at $10.
    expect(await booked(workspaceId)).toBe(3000);
  });

  type Given = (workspaceId: string) => unknown;
  test.each<[string, Given, object]>([
    ["the switch", () => (env.LIVE_MODEL = "off"), NONE],
    ["the key", () => vi.stubEnv("ANTHROPIC_API_KEY", ""), NONE],
    ["the owner's leave", stop, STOPPED],
    [
      "a store",
      (ws) => owner.query("delete from stores where workspace_id = $1", [ws]),
      NONE,
    ],
    [
      "a store that lets the app in",
      (ws) =>
        owner.query(
          "update stores set lost_at = now() where workspace_id = $1",
          [ws],
        ),
      NONE,
    ],
    ["Team", teamEnds, NO_PLAN],
    // A row that is left of payments that are no longer set up.
    ["payments", () => (billing.ready = false), NO_PLAN],
  ])("without %s alone: none", async (_, take, said) => {
    const { workspaceId } = await paying();
    await take(workspaceId);
    expect(await modelFor(workspaceId)).toEqual(said);
    expect(model.asked).toEqual([]);
  });

  test("a shop that never had a plan: none", async () => {
    const { workspaceId } = await shopify.ready();
    expect(await modelFor(workspaceId)).toEqual(NO_PLAN);
  });

  test("a plan that ended unnoticed is noticed", async () => {
    const { workspaceId } = await shopify.ready();
    await onTeam(workspaceId, { over: true });
    read.mockImplementation(async (id) => ({
      id,
      status: "cancelled",
      currentEnd: null,
      url: "",
      paise: null,
    }));
    expect(await modelFor(workspaceId)).toEqual(NO_PLAN);
    expect(read).toHaveBeenCalledTimes(1);
  });

  // Each has a plan that Razorpay would have to be asked about.
  test.each([
    ["a guest", (ws: string) => person(ws, "admin", { guest: true })],
    // Their workspace has no row of a store either, and they do try to pay.
    ["the reviewers, or a Sandbox shop", (ws: string) => person(ws, "admin")],
  ])("%s: none, stopped or not, and Razorpay is not asked", async (_, join) => {
    const workspaceId = await bareWorkspace();
    await join(workspaceId);
    await onTeam(workspaceId, { over: true });
    expect(await modelFor(workspaceId)).toEqual(NONE);
    await stop();
    expect(await modelFor(workspaceId)).toEqual(NONE);
    expect(read).not.toHaveBeenCalled();
  });

  test("nor is Razorpay asked while the site is stopped", async () => {
    const { workspaceId } = await shopify.ready();
    await onTeam(workspaceId, { over: true });
    await stop();
    expect(await modelFor(workspaceId)).toEqual(STOPPED);
    expect(read).not.toHaveBeenCalled();
  });

  test("a first try that is lost is not repeated, and stays booked", async () => {
    const { workspaceId } = await paying();
    const client = await modelFor(workspaceId);
    if ("rule" in client) throw new Error(client.rule);
    model.replies = ["lost", 429];
    await expect(client.messages.create(request)).rejects.toThrow();
    expect(model.asked).toHaveLength(1);
    expect(await booked(workspaceId)).toBeGreaterThan(1000);
  });

  test("the client is made in one place", () => {
    const making = globSync("src/**/*.{ts,tsx}", {
      exclude: ["src/app/.well-known/**"],
    }).filter((file) => /new Anthropic\(/.test(readFileSync(file, "utf8")));
    expect(making.map((f) => f.replaceAll("\\", "/"))).toEqual([
      "src/agent/who.ts",
    ]);
  });
});

/** Up to the policy's turn: what Records found is on record by then. */
const looked = () => {
  const [intake] = crew();
  const made = (turn: ReturnType<typeof calls>, name: string) =>
    turn({ ...request, model: name }, {}) as (typeof model)["replies"][number];
  return [
    intake,
    made(
      calls("records", { goal: "What was in it?", orderNumbers: [1007] }),
      "claude-sonnet-5-5",
    ),
    made(
      message(
        [
          {
            type: "text",
            text: JSON.stringify({
              status: "done",
              findings: [
                {
                  claim: "Two hats were ordered.",
                  sourceId: "1007",
                  quote: null,
                },
              ],
              unknowns: [],
            }),
          },
        ],
        "end_turn",
      ),
      "claude-haiku-5-5",
    ),
  ];
};
/** Something happens while this is being answered. */
const during = (
  answer: (typeof model)["replies"][number],
  work: () => unknown,
) => {
  return async () => {
    await work();
    return typeof answer === "function" ? answer() : answer;
  };
};

describe("a case", () => {
  test("of a shop that pays is worked, by the crew", async () => {
    const s = await paying();
    model.replies = crew();
    expect(await s.run()).toBe("taken_over");
    expect(await s.asked()).toMatchObject([{ rule: "real_shop" }]);
    expect(model.asked).toHaveLength(crew().length);
  });

  test("of a sample shop is not, and a no can't lead round", async () => {
    const workspaceId = await sampleShop();
    who = { workspaceId, userId: "someone", role: "admin" };
    answers = [
      async (id) => {
        expect(await no(id)).toMatchObject({ why: "refused" });
        await takeOver(id);
      },
    ];
    await caseFlow(workspaceId, "case1");
    const asked = await withWorkspace(workspaceId, (tx) =>
      tx.select().from(asks),
    );
    expect(asked).toMatchObject([{ ...NONE, found: [] }]);
    expect(model.asked).toEqual([]);
  });

  test("the plan ends between two rounds: each no asks once, until there is Team again", async () => {
    const s = await paying();
    model.replies = [...crew(), ...drafts({ ...reply, reply: "Which hat?" })];
    answers = [
      async (id) => {
        await teamEnds(s.workspaceId);
        await no(id);
      },
      no,
      async (id) => {
        expect(model.asked).toHaveLength(crew().length);
        expect(await s.asked()).toHaveLength(3);
        await onTeam(s.workspaceId);
        await no(id);
      },
    ];
    await s.run();
    const asked = await s.asked();
    expect(asked.toReversed()).toMatchObject([
      { rule: "real_shop" },
      { ...NO_PLAN, proposalId: null },
      { ...NO_PLAN, proposalId: null },
      { proposalId: expect.any(String) },
    ]);
    expect(model.replies).toEqual([]);
  });

  test.each([
    ["the shop's limit", "own", USED_UP],
    ["the site's limit", "other", USED_UP],
    ["the owner's stop", "stop", STOPPED],
  ])("%s comes between two calls: a person has it, with what was found, and a no goes on there", async (_, what, said) => {
    const s = await paying();
    const turns = looked();
    const last = turns.pop() as (typeof model)["replies"][number];
    const reached = () =>
      ({
        own: () => book(s.workspaceId, limitsMicros.shop),
        other: () => book("another", limitsMicros.site),
        stop,
      })[what as "own" | "other" | "stop"]();
    model.replies = [...turns, during(last, reached), ...drafts()];
    answers = [
      async (id) => {
        expect(model.asked).toHaveLength(3);
        await owner.query("truncate ai_months, site_stop");
        await no(id);
      },
    ];
    await s.run();
    const [drafted, held, ...more] = await s.asked();
    expect(more).toEqual([]);
    expect(held).toMatchObject({
      ...said,
      proposalId: null,
      found: ["records: Two hats were ordered."],
      wouldDo: "",
    });
    expect(drafted).toMatchObject({ rule: "real_shop" });
    expect(model.asked).toHaveLength(3 + drafts().length);
    expect(await s.turns()).toBe(3 + drafts().length);
  });

  test("a limit that is reached before the first call: nothing is asked", async () => {
    const s = await paying();
    await book(s.workspaceId, limitsMicros.shop);
    await s.run();
    expect(await s.asked()).toMatchObject([{ ...USED_UP, found: [] }]);
    expect(model.asked).toEqual([]);
  });

  test("the single agent is held by the same limit", async () => {
    const s = await paying();
    await s.in((tx) => tx.update(cases).set({ agentVersion: "solo-made-up" }));
    await book(s.workspaceId, limitsMicros.shop);
    await s.run();
    expect(await s.asked()).toMatchObject([USED_UP]);
    expect(model.asked).toEqual([]);
  });

  test("why is said in words that hold for both reasons, on the page, in the mail and in the history", async () => {
    const s = await paying();
    await teamEnds(s.workspaceId);
    await s.run();
    const [{ id, rule }] = await s.asked();
    const [detail, told] = await s.in(async (tx) => [
      await askDetail(tx, id),
      await story(tx, s.caseId, who),
    ]);
    expect(detail && askWords(detail).why).toEqual([
      "I can't go on without AI.",
    ]);
    expect(askMail({ id, rule }, null, "first").text).toContain(
      "Why: the shop had no AI to go on with.",
    );
    const asked = told?.entries.map((e) => e.text) ?? [];
    expect(asked).toContain("Asked: the shop had no AI to go on with");
    expect(JSON.stringify([detail, asked])).not.toMatch(/model is connected/);
  });
});
