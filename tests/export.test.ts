import pg from "pg";
import { afterEach, describe, expect, test, vi } from "vitest";
import { typedKey } from "@/api/arrival";
import { makeKey } from "@/api/keys";
import { GET } from "@/app/api/export/route";
import { requireMember } from "@/auth/guard";
import type { Role } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import {
  answers,
  answerUses,
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  limits,
  proposals,
  shopActions,
} from "@/db/schema";
import { defaultLimits } from "@/gate/limits";
import { exportOf } from "@/leaving/export";
import { builtInDays } from "@/shop/policy";
import { seedAnswer } from "../evals/fixture";
import { any, lateYes } from "./helpers/answers";
import { getSession, newEmail, person, signIn } from "./helpers/auth";
import { bareWorkspace, owner } from "./helpers/db";
import { openedUnder, savePolicy, shop } from "./helpers/shop";

// It works as it is, until a test makes one page fail.
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, withWorkspace: vi.fn(it.withWorkspace) };
});
vi.mock("@/auth/guard", async (real) => {
  const it = await real<typeof import("@/auth/guard")>();
  return { ...it, requireMember: vi.fn(it.requireMember) };
});
afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

/** Someone signed in, in this shop. */
async function signedIn(ws: string, role: Role = "admin") {
  const one = await person(ws, role);
  return { ...one, headers: await signIn(one.email) };
}
const ask = (headers = new Headers()) =>
  GET(new Request("http://localhost:3000/api/export", { headers }));
const download = async (headers: Headers) => {
  const text = await (await ask(headers)).text();
  return { text, file: JSON.parse(text) };
};
/** The parts as they are sent, one for each time the browser wants more. */
const reading = async (headers: Headers) => {
  const reader = (await ask(headers)).body
    ?.pipeThrough(new TextDecoderStream())
    .getReader();
  if (!reader) throw new Error("no body");
  return reader;
};
/** Calls this right before the first query whose text fits is sent. */
function beforeQuery(fits: RegExp, meanwhile: () => Promise<unknown>) {
  const query = pg.Client.prototype.query as (...sent: unknown[]) => unknown;
  const calls = { met: 0 };
  vi.spyOn(pg.Client.prototype, "query").mockImplementation(function (
    this: pg.Client,
    ...sent: unknown[]
  ) {
    const text = (sent[0] as { text?: string }).text ?? String(sent[0]);
    if (fits.test(text) && ++calls.met === 1)
      return meanwhile().then(() => query.apply(this, sent));
    return query.apply(this, sent);
  } as never);
  return calls;
}
const when = (minute: number) =>
  new Date(Date.UTC(2026, 11, 1, 9, minute, 0, 250));

/** Cases as rows alone, oldest first. The ids are in another order. */
const addCases = (ws: string, count: number, message = "Please help.") =>
  owner.query(
    `insert into cases (workspace_id, id, from_email, subject, message, state, created_at)
     select $1, gen_random_uuid(), 'kim@example.com', 'Number ' || n, $3, 'working',
       -- Two at a time share a time, and all of them the millisecond.
       timestamptz '2026-12-01 09:00:00.123Z' + n / 2 * interval '1 microsecond'
     from generate_series(1, $2::int) n`,
    [ws, count, message],
  );

/** What we have of Razorpay's about this shop, asked for so many hours ago. */
const subscribed = (ws: string, status: string, until: string, hours = 0) =>
  owner.query(
    `insert into auth.subscription (id, organization_id, status, current_end, url, checked_at)
     values ('sub_canary' || replace($1, '-', ''), $1, $2, $3, 'https://rzp.io/rzp/canary',
       now() - $4 * interval '1 hour')`,
    [ws, status, until, hours],
  );

test("everything the workspace holds, in one object, and nothing that opens it", async () => {
  const ws = await shop({ state: "closed" });
  await owner.query("update auth.organization set name = $2 where id = $1", [
    ws,
    'Kim\'s "Hats"',
  ]);
  const me = await signedIn(ws);
  const colleague = await person(ws, "approver");
  await owner.query(`update auth."user" set name = '' where id = $1`, [
    colleague.userId,
  ]);
  const named = await person(ws, "approver");
  await owner.query(`update auth."user" set name = 'Sam' where id = $1`, [
    named.userId,
  ]);
  const made = await makeKey(await requireMember(me.headers), "Till");
  if (typeof made === "string") throw new Error(made);
  await subscribed(ws, "active", "2027-01-26T18:30:00Z");
  const draft = {
    workspaceId: ws,
    caseId: "case1",
    action: "refund" as const,
    orderNumber: 10001,
    lines: [{ lineId: "o1-hat", quantity: 1 }],
    amountCents: 2400,
    clauses: ["4.1"],
    reply: "Refunded.",
    hash: "canary-hash",
  };
  const question = {
    workspaceId: ws,
    caseId: "case1",
    found: ["Ordered 34 days ago"],
    wouldDo: "Refund $24.00",
  };
  const ruling = {
    workspaceId: ws,
    kind: "late_parcel" as const,
    question: "The parcel came late.",
    ruling: "Count from delivery.",
    actions: ["refund" as const],
    when: { ...any, daysLateAtLeast: 1 },
    fromAsk: "ask2",
    fromCase: "case1",
    decidedBy: named.userId,
    policyVersion: 2,
  };
  await withWorkspace(ws, async (tx) => {
    await tx.update(cases).set({
      createdAt: when(0),
      idempotencyKey: "ticket-7",
      agentVersion: "crew-c544bbcd",
      policyVersion: 2,
      limitsVersion: 1,
      runId: "canary-run",
      replay: { turns: [{ text: "canary-replay" }] },
    });
    await tx.insert(caseEvents).values({
      workspaceId: ws,
      caseId: "case1",
      seq: 1,
      kind: "model_turn",
      data: { text: "canary-turn" },
    });
    await tx.insert(proposals).values([
      { ...draft, id: "p1", author: "crew", createdAt: when(1) },
      {
        ...draft,
        id: "p2",
        author: colleague.userId,
        lines: [],
        amountCents: 2000,
        createdAt: when(4),
      },
    ]);
    await tx.insert(asks).values([
      {
        ...question,
        id: "ask1",
        proposalId: "p1",
        rule: "over_limit",
        question: "Refund $24.00?",
        createdAt: when(2),
      },
      {
        ...question,
        id: "ask2",
        rule: "policy_silent",
        question: "What now?",
        createdAt: when(3),
      },
    ]);
    await tx.insert(decisions).values([
      {
        workspaceId: ws,
        askId: "ask1",
        choice: "decline",
        proposalId: "p1",
        proposalHash: "canary-hash",
        reason: "Too much.",
        userId: me.userId,
        createdAt: when(3),
      },
      {
        workspaceId: ws,
        askId: "ask2",
        choice: "change",
        proposalId: "p2",
        userId: colleague.userId,
        createdAt: when(4),
      },
    ]);
    await tx.insert(executions).values({
      workspaceId: ws,
      id: "x1",
      proposalId: "p2",
      state: "done",
    });
    await tx.insert(shopActions).values({
      workspaceId: ws,
      id: "act1",
      caseId: "case1",
      orderId: "o1",
      kind: "refund",
      amountCents: 2000,
      lines: [],
      executionId: "x1",
      createdAt: when(5),
    });
    await tx.insert(limits).values({
      workspaceId: ws,
      version: 1,
      values: { ...defaultLimits, refund: { maxCents: 1000, alwaysAsk: true } },
      author: me.userId,
      createdAt: when(0),
    });
    await savePolicy(tx, 2, { returnDays: 45, clauses: ["No hats back."] });
    await savePolicy(tx, 3, { returnDays: 60 });
    await tx.insert(answers).values([
      {
        ...ruling,
        id: "ans_1",
        createdAt: when(6),
        reviewOn: when(8),
        retiredAt: when(7),
        retiredBy: me.userId,
      },
      {
        ...ruling,
        id: "ans_2",
        replaces: "ans_1",
        earlierVersions: [1],
        confirmedBy: me.userId,
        createdAt: when(7),
        reviewOn: when(9),
        wrongAt: when(8),
        wrongBy: colleague.userId,
        wrongCase: "case1",
      },
    ]);
    // Two that one draft used. The facts they held on are on no page.
    await tx.insert(answerUses).values(
      ["ans_2", "ans_1"].map((answerId) => ({
        workspaceId: ws,
        caseId: "case1",
        proposalId: "p2",
        answerId,
        facts: { note: "canary-facts" } as never,
      })),
    );
  });

  const { text, file } = await download(me.headers);
  const { cases: found, ...rest } = file;
  const at = (minute: number) => when(minute).toISOString();
  const saved = {
    kind: ruling.kind,
    question: ruling.question,
    ruling: ruling.ruling,
    actions: ruling.actions,
    when: ruling.when,
    fromCase: "case1",
    fromAsk: "ask2",
    policyVersion: 2,
    by: "Sam",
  };
  const no = { replaces: null, confirmedBy: null };
  const good = { wrongAt: null, wrongBy: null, wrongCase: null };
  const { hash: _, workspaceId: __, caseId: ___, ...sent } = draft;
  const { workspaceId: ____, caseId: _____, ...put } = question;
  expect(rest).toEqual({
    exportedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.+Z$/),
    workspace: 'Kim\'s "Hats"',
    currency: "USD",
    plan: {
      name: "Team",
      status: "active",
      until: "2027-01-26T18:30:00.000Z",
    },
    // The built-in ones too: a case names the versions it ran under.
    limits: [
      { version: 0, limits: defaultLimits, by: "Shepley", createdAt: null },
      {
        version: 1,
        limits: {
          ...defaultLimits,
          refund: { maxCents: 1000, alwaysAsk: true },
        },
        by: "You",
        createdAt: at(0),
      },
    ],
    policies: [
      {
        version: 1,
        days: builtInDays,
        clauses: [],
        by: "Shepley",
        createdAt: null,
      },
      {
        version: 2,
        days: { ...builtInDays, returnDays: 45 },
        clauses: ["No hats back."],
        by: "Someone",
        createdAt: expect.any(String),
      },
      {
        version: 3,
        days: { ...builtInDays, returnDays: 60 },
        clauses: [],
        by: "Someone",
        createdAt: expect.any(String),
      },
    ],
    answers: [
      {
        ...saved,
        ...no,
        ...good,
        id: "ans_1",
        earlierVersions: [],
        createdAt: at(6),
        reviewOn: at(8),
        retiredAt: at(7),
        retiredBy: "You",
      },
      {
        ...saved,
        id: "ans_2",
        replaces: "ans_1",
        earlierVersions: [1],
        confirmedBy: "You",
        createdAt: at(7),
        reviewOn: at(9),
        retiredAt: null,
        retiredBy: null,
        wrongAt: at(8),
        // Whoever has no name is not named by their address.
        wrongBy: "Someone",
        wrongCase: "case1",
      },
    ],
  });
  expect(found).toEqual([
    {
      id: "case1",
      from: "c1@example.com",
      subject: "Help",
      message: "Please help.",
      createdAt: at(0),
      blankedAt: null,
      idempotencyKey: "ticket-7",
      state: "closed",
      crewVersion: "crew-c544bbcd",
      policyVersion: 2,
      limitsVersion: 1,
      proposals: [
        { ...sent, id: "p1", by: "Shepley", createdAt: at(1), outcome: null },
        {
          ...sent,
          id: "p2",
          lines: [],
          amountCents: 2000,
          by: "Someone",
          createdAt: at(4),
          outcome: "done",
        },
      ],
      asks: [
        {
          ...put,
          id: "ask1",
          proposalId: "p1",
          rule: "over_limit",
          question: "Refund $24.00?",
          createdAt: at(2),
          decision: {
            choice: "decline",
            proposalId: "p1",
            reason: "Too much.",
            by: "You",
            createdAt: at(3),
          },
        },
        {
          ...put,
          id: "ask2",
          proposalId: null,
          rule: "policy_silent",
          question: "What now?",
          createdAt: at(3),
          decision: {
            choice: "change",
            proposalId: "p2",
            reason: null,
            by: "Someone",
            createdAt: at(4),
          },
        },
      ],
      answersUsed: [
        { answerId: "ans_1", proposalId: "p2" },
        { answerId: "ans_2", proposalId: "p2" },
      ],
      done: {
        action: "refund",
        orderNumber: 10001,
        amountCents: 2000,
        lines: [],
        createdAt: at(5),
      },
    },
  ]);

  const { rows } = await owner.query<{ hash: string; prefix: string }>(
    "select hash, prefix from auth.api_key where organization_id = $1",
    [ws],
  );
  const session = (await (await getSession(me.headers)).json()).session;
  for (const [what, secret] of Object.entries({
    key: made.key,
    prefix: rows[0].prefix,
    hash: rows[0].hash,
    session: session.token,
    turn: "canary",
    mine: me.email,
    theirs: colleague.email,
    id: colleague.userId,
    ws,
    subscription: "sub_",
    link: "rzp.io",
  }))
    expect(text.includes(secret), what).toBe(false);
});

test.each([
  [null, { name: "Sandbox", status: null, until: null }],
  // It keeps its end in the future: only the state says what holds.
  [
    ["cancelled", "2099-01-01"],
    { name: "Sandbox", status: "cancelled", until: null },
  ],
  // Nobody could ask Razorpay since: the plan that holds is not Team any more.
  [
    ["active", "2026-01-01", 2],
    { name: "Sandbox", status: "active", until: "2026-01-01T00:00:00.000Z" },
  ],
] as const)("the plan of a shop with %j", async (has, plan) => {
  const ws = await bareWorkspace();
  if (has) {
    const [status, until, hours] = has;
    await subscribed(ws, status, `${until}T00:00:00Z`, hours);
  }
  const { headers } = await signedIn(ws);
  expect((await download(headers)).file.plan).toEqual(plan);
});

test("a download that no browser opens as a page, named after the day", async () => {
  const { headers } = await signedIn(await bareWorkspace());
  vi.useFakeTimers({ now: new Date("2026-12-24T23:59:00Z"), toFake: ["Date"] });
  // Signed in later than that: the clock went back. Only the name is looked at.
  const res = await ask(headers).finally(() => vi.useRealTimers());
  expect(res.status).toBe(200);
  expect(Object.fromEntries(res.headers)).toEqual({
    "content-type": "application/json",
    "content-disposition":
      'attachment; filename="shepley-export-2026-12-24.json"',
    "x-content-type-options": "nosniff",
    "cache-control": "private, no-store",
  });
  expect(await res.json()).toMatchObject({
    exportedAt: "2026-12-24T23:59:00.000Z",
    answers: [],
    cases: [],
  });
});

test("odd texts come out as they are kept", async () => {
  const ws = await bareWorkspace();
  const { headers } = await signedIn(ws);
  const odd = [
    `She said "no" and 'yes'. C:\\new\\table`,
    "Line one\nline two\r\n\ttab\u2028\u2029\u0001",
    "</script><script>alert(1)</script><!--",
    "Half \ud83d of it, and whole \u{1f3a9}",
    '"}],"cases":[{',
  ];
  await withWorkspace(ws, (tx) =>
    tx.insert(cases).values(
      odd.map((text, i) => ({
        workspaceId: ws,
        id: `odd${i}`,
        fromEmail: "kim@example.com",
        subject: text,
        message: text,
        state: "working" as const,
        createdAt: when(i),
      })),
    ),
  );
  const { file } = await download(headers);
  // The database has no half letters: it keeps a mark in their place.
  const kept = odd.map((text) => text.toWellFormed());
  expect(file.cases.map((c: { message: string }) => c.message)).toEqual(kept);
  expect(file.cases.map((c: { subject: string }) => c.subject)).toEqual(kept);
});

test("answered while it is read: the file shows none of it", async () => {
  const ws = await shop();
  const { headers, userId } = await signedIn(ws);
  const draft = {
    workspaceId: ws,
    caseId: "case1",
    action: "refund" as const,
    orderNumber: 10001,
    lines: [],
    amountCents: 2000,
    clauses: [],
    reply: "Refunded.",
    hash: "h",
  };
  await withWorkspace(ws, async (tx) => {
    await tx.insert(proposals).values({ ...draft, id: "p1", author: "crew" });
    await tx.insert(asks).values({
      workspaceId: ws,
      id: "ask1",
      caseId: "case1",
      proposalId: "p1",
      rule: "over_limit",
      question: "Refund $20.00?",
      found: [],
      wouldDo: "Refund $20.00",
    });
  });
  /** Someone changes the refund, and it is carried out. */
  const answer = () =>
    withWorkspace(ws, async (tx) => {
      await tx.insert(proposals).values({ ...draft, id: "p2", author: userId });
      await tx.insert(decisions).values({
        workspaceId: ws,
        askId: "ask1",
        choice: "change",
        proposalId: "p2",
        userId,
      });
      await tx.insert(executions).values({
        workspaceId: ws,
        id: "x1",
        proposalId: "p2",
        state: "done",
      });
      await tx.insert(shopActions).values({
        workspaceId: ws,
        id: "act1",
        caseId: "case1",
        orderId: "o1",
        kind: "refund",
        amountCents: 2000,
        lines: [],
        executionId: "x1",
      });
    });
  // Everything of the page is read but the proposals. Read a moment later, the
  // new one would be in the file and the decision that made it not.
  const calls = beforeQuery(/ from "proposals"/, answer);
  const [found] = (await download(headers)).file.cases;
  expect(calls.met).toBe(1);
  expect(found.asks).toMatchObject([{ id: "ask1", decision: null }]);
  expect(found.done).toBeNull();
  expect(found.proposals).toMatchObject([{ id: "p1", outcome: null }]);
});

test("a policy saved, and an answer under it, while the settings are read: neither is in the file, or both", async () => {
  const ws = await bareWorkspace();
  const { headers } = await signedIn(ws);
  const calls = beforeQuery(/ from "answers"/, () =>
    withWorkspace(ws, async (tx) => {
      await savePolicy(tx, 2, { returnDays: 45 });
      await seedAnswer(tx, { ...lateYes, policyVersion: 2 }, when(0));
    }),
  );
  const { file } = await download(headers);
  expect(calls.met).toBe(1);
  expect(file.policies.map((p: { version: number }) => p.version)).toEqual([1]);
  expect(file.answers).toEqual([]);
});

test("a ticket that staff typed has no key in it, and no mark of one", async () => {
  const ws = await shop();
  await withWorkspace(ws, (tx) =>
    tx.update(cases).set({ idempotencyKey: typedKey("form-1") }),
  );
  let text = "";
  for await (const part of exportOf(
    { userId: "u1", workspaceId: ws, role: "admin" },
    when(0),
  ))
    text += part;
  expect(JSON.parse(text).cases).toMatchObject([
    { id: "case1", idempotencyKey: null },
  ]);
  expect(text).not.toMatch(/typed|form-1/);
});

test("a case that comes in while it is read names nothing that the file has not", async () => {
  const ws = await shop();
  const parts = exportOf(
    { userId: "u1", workspaceId: ws, role: "admin" },
    when(0),
  );
  let text = (await parts.next()).value as string;
  // New limits, a new policy and an answer, and a case that runs under them.
  const answerId = await withWorkspace(ws, async (tx) => {
    await tx.insert(limits).values({
      workspaceId: ws,
      version: 1,
      values: defaultLimits,
      author: "u1",
    });
    await savePolicy(tx, 2, { returnDays: 45 });
    const id = await seedAnswer(tx, { ...lateYes, policyVersion: 2 }, when(0));
    await openedUnder(tx, 2, 1);
    await tx.insert(proposals).values({
      workspaceId: ws,
      id: "p1",
      caseId: "case1",
      action: "reply_only",
      lines: [],
      clauses: [],
      reply: "Yes.",
      hash: "h",
      author: "crew",
    });
    await tx.insert(answerUses).values({
      workspaceId: ws,
      caseId: "case1",
      proposalId: "p1",
      answerId: id,
      facts: {} as never,
    });
    return id;
  });
  for await (const part of parts) text += part;
  const file = JSON.parse(text);
  const found = file.cases.find((c: { id: string }) => c.id === "case1");
  expect(found).toMatchObject({
    policyVersion: 2,
    limitsVersion: 1,
    answersUsed: [{ answerId, proposalId: "p1" }],
  });
  const versions = (of: { version: number }[]) => of.map((v) => v.version);
  expect(versions(file.policies)).toEqual([1, 2]);
  expect(versions(file.limits)).toEqual([0, 1]);
  expect(file.answers).toMatchObject([{ id: answerId }]);
});

describe("many cases", () => {
  test("250 come out once each, in order, 100 at a time", async () => {
    const ws = await bareWorkspace();
    const { headers } = await signedIn(ws);
    await addCases(ws, 250);
    await addCases(await bareWorkspace(), 5, "Another shop's");
    const { rows } = await owner.query<{ id: string }>(
      "select id from cases where workspace_id = $1 order by created_at, id",
      [ws],
    );
    vi.mocked(withWorkspace).mockClear();
    const { text, file } = await download(headers);
    expect(file.cases.map((c: { id: string }) => c.id)).toEqual(
      rows.map((r) => r.id),
    );
    expect(text).not.toContain("Another shop's");
    // Three pages of cases, and the settings.
    expect(withWorkspace).toHaveBeenCalledTimes(4);
  });

  test("exactly one page: the file still ends", async () => {
    const ws = await bareWorkspace();
    const { headers } = await signedIn(ws);
    await addCases(ws, 100);
    expect((await download(headers)).file.cases).toHaveLength(100);
  });

  test("read only as fast as the browser takes them, and no more once it goes away", async () => {
    const ws = await bareWorkspace();
    const { headers } = await signedIn(ws);
    await addCases(ws, 500);
    vi.mocked(withWorkspace).mockClear();
    const res = await ask(headers);
    const calm = () => new Promise((later) => setTimeout(later, 300));
    await calm();
    // One part waits to be taken: how the file begins, without a case.
    expect(withWorkspace).toHaveBeenCalledTimes(0);
    const reader = res.body?.getReader();
    for (const pages of [1, 2]) {
      await reader?.read();
      await calm();
      expect(withWorkspace).toHaveBeenCalledTimes(pages);
    }
    await reader?.cancel();
    await calm();
    expect(withWorkspace).toHaveBeenCalledTimes(2);
  });
});

test.for([
  "a part is read",
  "the member is looked at again",
] as const)("the browser goes away while %s: no failure, and nothing more is read", async (during) => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ws = await bareWorkspace();
  const { headers } = await signedIn(ws);
  await addCases(ws, 500);
  const calm = () => new Promise((later) => setTimeout(later, 300));
  const reader = (await ask(headers)).body?.getReader();
  // The first part waits to be taken. The next one is held up.
  await vi.waitFor(() => expect(requireMember).toHaveBeenCalledTimes(2), 5000);
  await vi.mocked(requireMember).mock.results[1].value;
  await calm();
  const held = Promise.withResolvers<void>();
  const hold = (of: typeof withWorkspace | typeof requireMember) => {
    const it = vi.mocked(of as (...asked: unknown[]) => Promise<unknown>);
    const really = it.getMockImplementation();
    it.mockClear().mockImplementationOnce(async (...asked) => {
      await held.promise;
      return really?.(...asked);
    });
  };
  const reading = during === "a part is read";
  vi.mocked(requireMember).mockClear();
  vi.mocked(withWorkspace).mockClear();
  hold(reading ? withWorkspace : requireMember);
  await reader?.read();
  await vi.waitFor(
    () =>
      expect(reading ? withWorkspace : requireMember).toHaveBeenCalledTimes(1),
    10_000,
  );
  const gone = reader?.cancel();
  held.resolve();
  await gone;
  await calm();
  expect(log.mock.calls).toEqual([]);
  expect(withWorkspace).toHaveBeenCalledTimes(1);
  expect(requireMember).toHaveBeenCalledTimes(reading ? 0 : 1);
});

describe("what breaks the download off", () => {
  /** Two parts are read, then this happens. The rest never looks whole. */
  async function broken(meanwhile: (ws: string, userId: string) => unknown) {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ws = await bareWorkspace();
    const { headers, userId } = await signedIn(ws);
    await addCases(ws, 450);
    const reader = await reading(headers);
    let text = "";
    const next = async () => {
      const { value, done } = await reader.read();
      text += value ?? "";
      return !done;
    };
    await next();
    await next();
    await meanwhile(ws, userId);
    await expect(
      (async () => {
        while (await next());
      })(),
    ).rejects.toThrow("The export broke off");
    expect(() => JSON.parse(text)).toThrow();
    return log.mock.calls;
  }

  test("a page that cannot be read", async () => {
    const said = await broken(() =>
      vi.mocked(withWorkspace).mockRejectedValueOnce(
        new Error("Failed query: kim@example.com", {
          cause: new Error("connection lost"),
        }),
      ),
    );
    expect(said).toEqual([["GET /api/export: connection lost"]]);
  });

  // Its rows are gone then, and a file without them would look whole.
  test("the workspace is deleted", async () => {
    const said = await broken((ws) =>
      owner.query("delete from auth.organization where id = $1", [ws]),
    );
    expect(said).toEqual([["GET /api/export: no_workspace"]]);
  });

  test("whoever asked is no admin any more", async () => {
    const said = await broken((_, userId) =>
      owner.query(
        "update auth.member set role = 'approver' where user_id = $1",
        [userId],
      ),
    );
    expect(said).toEqual([["GET /api/export: forbidden"]]);
  });

  test("they are in another workspace by now", async () => {
    const other = await bareWorkspace();
    const said = await broken((_, userId) =>
      owner.query(
        "update auth.member set organization_id = $2 where user_id = $1",
        [userId, other],
      ),
    );
    expect(said).toEqual([["GET /api/export: another workspace"]]);
  });
});

describe("who gets none", () => {
  test.for([
    "viewer",
    "approver",
  ] as const)("%s: 403, and nothing is read", async (role) => {
    const ws = await bareWorkspace();
    const { headers } = await signedIn(ws, role);
    vi.mocked(withWorkspace).mockClear();
    const res = await ask(headers);
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(withWorkspace).not.toHaveBeenCalled();
  });

  test("someone signed out, and someone without a workspace", async () => {
    const out = await ask();
    expect([out.status, await out.json()]).toEqual([
      401,
      { error: "signed_out" },
    ]);
    const none = await ask(await signIn(newEmail()));
    expect([none.status, await none.json()]).toEqual([
      403,
      { error: "no_workspace" },
    ]);
  });
});

test("a sign-in from days ago is enough, and so is a guest's", async () => {
  const ws = await bareWorkspace();
  const { headers, userId } = await signedIn(ws);
  await owner.query(
    "update auth.session set created_at = now() - interval '3 days' where user_id = $1",
    [userId],
  );
  expect((await ask(headers)).status).toBe(200);
  await owner.query(`update auth."user" set guest = true where id = $1`, [
    userId,
  ]);
  const res = await ask(headers);
  // Guests are counted, and pnpm test runs the guest tests on this database next.
  await owner.query(`update auth."user" set guest = false where id = $1`, [
    userId,
  ]);
  expect(res.status).toBe(200);
  await res.body?.cancel();
});
