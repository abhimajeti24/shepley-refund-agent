import Anthropic from "@anthropic-ai/sdk";
import { eq, sql } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { getRun, type Run, start } from "workflow/api";
import {
  HookConflictError,
  RunExpiredError,
  WorkflowRunNotFoundError,
  WorkflowStartError,
} from "workflow/errors";
import { getWorld } from "workflow/runtime";
import { apiCase } from "@/api/cases";
import { openTicket } from "@/api/tickets";
import { story } from "@/app/(app)/cases/[id]/story";
import { type Facts, factsOf } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import type { Member } from "@/auth/guard";
import { usage } from "@/billing/usage";
import { withWorkspace } from "@/db/client";
import { asks, cases, shopActions } from "@/db/schema";
import { answerAsk, startSampleCase, undo } from "@/flows/start";
import { guestLimits } from "@/guest/limits";
import type { Proposal } from "@/shop/actions";
import { past } from "../helpers/cases";
import { owner } from "../helpers/db";
import { said } from "../helpers/log";
import { shop } from "../helpers/shop";

// Each works as it is, until a test makes one call of it wait or fail.
vi.mock("workflow/api", async (real) => {
  const it = await real<typeof import("workflow/api")>();
  return { ...it, start: vi.fn(it.start) };
});
vi.mock("@/db/client", async (real) => {
  const it = await real<typeof import("@/db/client")>();
  return { ...it, withWorkspace: vi.fn(it.withWorkspace) };
});
const { start: really } =
  await vi.importActual<typeof import("workflow/api")>("workflow/api");
const lost = () => new Error("connection lost");
/** The next start goes this way. `go` really starts the run. */
const nextStart = (way: (go: () => Promise<Run<unknown>>) => unknown) =>
  vi
    .mocked(start)
    .mockImplementationOnce(((...args: Parameters<typeof really>) =>
      way(() => really(...args))) as typeof start);

// A step runs in this process, with the same SDK. Every client it makes asks
// for this name as it is made, and could send its requests nowhere.
const clients = vi.spyOn(
  Anthropic.prototype as unknown as { _instrumentationScope(): unknown },
  "_instrumentationScope",
);
const sent = vi.fn(async () => {
  throw new Error("A test tried to reach the network");
});
beforeEach(() => {
  vi.stubGlobal("fetch", sent);
  // A key nobody has, at an address nobody answers.
  vi.stubEnv("ANTHROPIC_API_KEY", "made-up");
  vi.stubEnv("ANTHROPIC_BASE_URL", "http://127.0.0.1:9");
});
afterEach(() => {
  expect(clients).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
  vi.mocked(start).mockReset();
  vi.mocked(withWorkspace).mockReset();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const ticket = {
  from: "c1@example.com",
  subject: "Torn hat",
  message: "It came torn.",
};
const real = (workspaceId: string) => ({ workspaceId, guest: false });
const guest = (workspaceId: string) => ({ workspaceId, guest: true });
const member = (workspaceId: string): Member => ({
  userId: "u1",
  workspaceId,
  role: "approver",
});
/** A shop without a case, whose customer c1 wrote the ticket. */
async function emptyShop() {
  const ws = await shop();
  await owner.query("delete from cases where workspace_id = $1", [ws]);
  return ws;
}
async function opened(...args: Parameters<typeof openTicket>) {
  const made = await openTicket(...args);
  if (typeof made === "string") throw new Error(made);
  if ("refused" in made) throw new Error(made.refused);
  return made;
}
const look = (ws: string) =>
  withWorkspace(ws, async (tx) => ({
    cases: await tx
      .select({ id: cases.id, state: cases.state, runId: cases.runId })
      .from(cases),
    asks: await tx
      .select({
        id: asks.id,
        caseId: asks.caseId,
        rule: asks.rule,
        question: asks.question,
      })
      .from(asks),
  }));
const until = <T>(check: () => Promise<T>) =>
  vi.waitFor(check, { timeout: 30_000, interval: 100 });
/** Waits for the shop's one case to ask its one question. */
const asked = (ws: string) =>
  until(async () => {
    const found = await look(ws);
    expect(found).toMatchObject({
      cases: [{ state: "waiting" }],
      asks: [{ rule: "model_unavailable" }],
    });
    return found.asks[0];
  });
/** A person takes it over, and the run ends. */
async function takenOver(ws: string, runId: string) {
  const { id } = await asked(ws);
  expect(await answerAsk(member(ws), id, { choice: "take_over" })).toEqual({
    ok: true,
  });
  await until(async () => expect(await getRun(runId).status).toBe("completed"));
}
/** How often this shop asked for a run, and the runs that came of it. */
const runsOf = async (ws: string) => {
  const tried = vi
    .mocked(start)
    .mock.calls.map((args, i) => ({
      of: (args as unknown as [unknown, unknown[]])[1][0],
      run: vi.mocked(start).mock.results[i].value as ReturnType<typeof start>,
    }))
    .filter(({ of }) => of === ws);
  const runs = await Promise.allSettled(tried.map(({ run }) => run));
  return {
    tried: tried.length,
    ids: runs.flatMap((r) => (r.status === "fulfilled" ? [r.value.runId] : [])),
  };
};
/** The run starts, and then the database cannot be reached once. */
const thenNoDatabase = async (go: () => Promise<Run<unknown>>) => {
  const run = await go();
  vi.mocked(withWorkspace).mockRejectedValueOnce(lost());
  return run;
};
/** Runs that start now stay pending: their first message arrives when told to. */
async function lateMessages() {
  const world = await getWorld();
  const send = world.queue.bind(world);
  const late: (() => Promise<unknown>)[] = [];
  const queue = vi.spyOn(world, "queue").mockImplementation(async (...args) => {
    late.push(() => send(...args));
    return { messageId: null };
  });
  return async () => {
    queue.mockRestore();
    await Promise.all(late.splice(0).map((go) => go()));
  };
}
/** Everyone who calls waits here until this many have. */
function meeting(size: number) {
  const { promise, resolve } = Promise.withResolvers<void>();
  let here = 0;
  return () => {
    if (++here === size) resolve();
    return promise;
  };
}
/** Keeps a case as it is: whatever would change it waits until it is let go. */
async function hold(ws: string) {
  const client = await owner.connect();
  await client.query("begin");
  await client.query("select 1 from cases where workspace_id = $1 for update", [
    ws,
  ]);
  let held = true;
  return async () => {
    if (!held) return;
    held = false;
    await client.query("commit");
    client.release();
  };
}

test("the net under these tests holds: a client that is made is seen", () => {
  new Anthropic({ apiKey: "made-up" });
  expect(clients).toHaveBeenCalledTimes(1);
  clients.mockClear();
});

describe("the same request twice", () => {
  test("two at once: one case, one run, one question, the same answer", async () => {
    const ws = await emptyShop();
    // Both get as far as starting a run before either has one.
    const both = meeting(2);
    for (let i = 0; i < 2; i++) nextStart((go) => both().then(go));
    const [a, b] = await Promise.all([
      opened(real(ws), ticket, "k1"),
      opened(real(ws), ticket, "k1"),
    ]);
    expect(a.caseId).toBe(b.caseId);
    expect([a.repeated, b.repeated].sort()).toEqual([false, true]);
    const { tried, ids } = await runsOf(ws);
    expect(tried).toBe(2);
    expect(ids).toHaveLength(1);
    await asked(ws);
    expect(await look(ws)).toEqual({
      cases: [{ id: a.caseId, state: "waiting", runId: ids[0] }],
      asks: [
        {
          id: expect.any(String),
          caseId: a.caseId,
          rule: "model_unavailable",
          question: "No model is connected here, so this one is yours.",
        },
      ],
    });
  });

  test("ten at once, in a guest's shop too", async () => {
    const ws = await emptyShop();
    const all = await Promise.all(
      Array.from({ length: 10 }, () => opened(guest(ws), ticket, "k1")),
    );
    expect(new Set(all.map((t) => t.caseId)).size).toBe(1);
    expect(all.filter((t) => !t.repeated)).toHaveLength(1);
    const { ids } = await runsOf(ws);
    expect(ids).toHaveLength(1);
    await asked(ws);
    expect((await look(ws)).cases).toMatchObject([{ runId: ids[0] }]);
  });

  test("the start fails: an error, the case stays, and the repeat gives it its run", async () => {
    const ws = await emptyShop();
    vi.mocked(start).mockRejectedValueOnce(lost());
    await expect(openTicket(real(ws), ticket, "k1")).rejects.toThrow(
      "connection lost",
    );
    const left = await look(ws);
    expect(left).toEqual({
      cases: [{ id: expect.any(String), state: "working", runId: null }],
      asks: [],
    });
    expect(await openTicket(real(ws), ticket, "k1")).toEqual({
      caseId: left.cases[0].id,
      repeated: true,
    });
    await asked(ws);
    const { ids } = await runsOf(ws);
    expect(ids).toHaveLength(1);
    expect((await look(ws)).cases).toMatchObject([{ runId: ids[0] }]);
  });

  /** The first request dies right after its run started, so nobody wrote down which. */
  async function diedAfterStart(who: ReturnType<typeof real>) {
    const ws = who.workspaceId;
    let letGo = async () => {};
    let runId = "";
    nextStart(async (go) => {
      letGo = await hold(ws);
      ({ runId } = await go());
      throw lost();
    });
    await expect(openTicket(who, ticket, "k1")).rejects.toThrow(
      "connection lost",
    );
    return { runId, letGo };
  }

  test("the server dies after the start: the repeat finds the run that is there", async () => {
    const ws = await emptyShop();
    const { runId, letGo } = await diedAfterStart(real(ws));
    try {
      expect((await look(ws)).cases).toMatchObject([
        { state: "working", runId: null },
      ]);
      // The case can change again only once the second start has its answer.
      nextStart((go) => go().finally(letGo));
      expect(await opened(real(ws), ticket, "k1")).toMatchObject({
        repeated: true,
      });
    } finally {
      await letGo();
    }
    expect((await runsOf(ws)).ids).toEqual([]);
    await asked(ws);
    expect((await look(ws)).cases).toMatchObject([{ runId }]);
  });

  const statusOf = (runId: string) => getRun(runId).status;
  const untouched = {
    cases: [{ state: "working", runId: null }],
    asks: [],
  };

  test("two at once, and the run has not begun: neither fails", async () => {
    const ws = await emptyShop();
    const deliver = await lateMessages();
    const both = meeting(2);
    for (let i = 0; i < 2; i++) nextStart((go) => both().then(go));
    const [a, b] = await Promise.all([
      opened(real(ws), ticket, "k1"),
      opened(real(ws), ticket, "k1"),
    ]).finally(deliver);
    expect(a.caseId).toBe(b.caseId);
    const { tried, ids } = await runsOf(ws);
    expect([tried, ids.length]).toEqual([2, 1]);
    await asked(ws);
    expect((await look(ws)).cases).toMatchObject([{ runId: ids[0] }]);
  });

  test("the run begins while the repeat looks for it: the repeat writes it down", async () => {
    const ws = await emptyShop();
    const deliver = await lateMessages();
    const { runId, letGo } = await diedAfterStart(real(ws));
    await letGo();
    expect(await statusOf(runId)).toBe("pending");
    const repeat = opened(real(ws), ticket, "k1");
    const early = await Promise.race([
      repeat,
      new Promise<"looks">((late) => setTimeout(() => late("looks"), 1200)),
    ]);
    await deliver();
    expect(early).toBe("looks");
    expect(await repeat).toMatchObject({ repeated: true });
    await asked(ws);
    expect((await look(ws)).cases).toMatchObject([{ runId }]);
  });

  test("the run's first message is lost: the repeat fails too, until the library wakes the run", async () => {
    const ws = await emptyShop();
    const queue = vi.spyOn(await getWorld(), "queue").mockRejectedValue(lost());
    let runId = "";
    nextStart((go) =>
      go().catch((e) => {
        if (WorkflowStartError.is(e)) runId = e.runId;
        throw e;
      }),
    );
    await expect(openTicket(real(ws), ticket, "k1"))
      .rejects.toThrow()
      .finally(() => queue.mockRestore());
    expect(await statusOf(runId)).toBe("pending");

    await expect(openTicket(real(ws), ticket, "k1")).rejects.toThrow(runId);
    const left = await look(ws);
    expect(left).toMatchObject(untouched);
    expect(await statusOf(runId)).toBe("pending");

    // The library sends the message again once the run is a minute old.
    const now = Date.now;
    const clock = vi.spyOn(Date, "now").mockImplementation(() => now() + 61e3);
    expect(
      await openTicket(real(ws), ticket, "k1").finally(() =>
        clock.mockRestore(),
      ),
    ).toEqual({ caseId: left.cases[0].id, repeated: true });
    await asked(ws);
    expect((await look(ws)).cases).toMatchObject([{ runId }]);
    expect(await runsOf(ws)).toEqual({ tried: 3, ids: [] });
  });

  /** A start is refused for a run that nobody can find. */
  const refusedForNobody = () => {
    throw new HookConflictError("case:x", "wrun_01ARZ3NDEKTSV4RRFFQ69G5FAV");
  };

  test("the conflict names no run at all: the repeat fails, and the next one starts the run", async () => {
    const ws = await emptyShop();
    vi.mocked(start).mockRejectedValueOnce(lost());
    await expect(openTicket(real(ws), ticket, "k1")).rejects.toThrow();
    nextStart(async () => refusedForNobody());
    await expect(openTicket(real(ws), ticket, "k1")).rejects.toThrow(
      "already in use",
    );
    const left = await look(ws);
    expect(left).toMatchObject(untouched);
    // The library has let go of the token.
    expect(await openTicket(real(ws), ticket, "k1")).toEqual({
      caseId: left.cases[0].id,
      repeated: true,
    });
    const { ids } = await runsOf(ws);
    expect(ids).toHaveLength(1);
    await asked(ws);
    expect((await look(ws)).cases).toMatchObject([{ runId: ids[0] }]);
  });

  test("the run cannot be read, but its case has moved on: there is nothing to do", async () => {
    const ws = await emptyShop();
    vi.mocked(start).mockRejectedValueOnce(lost());
    await expect(openTicket(guest(ws), ticket, "k1")).rejects.toThrow();
    nextStart(async () => {
      await owner.query(
        "update cases set state = 'closed' where workspace_id = $1",
        [ws],
      );
      refusedForNobody();
    });
    expect(await opened(guest(ws), ticket, "k1")).toMatchObject({
      repeated: true,
    });
    expect((await look(ws)).cases).toMatchObject([
      { state: "closed", runId: null },
    ]);
  });

  test.each([
    ["is not there", new WorkflowRunNotFoundError("wrun_x"), 0],
    ["has expired", new RunExpiredError("gone"), 0],
    ["gets no answer", new Error("the service refuses"), 1],
  ])("a run that %s is read as not begun, logged only if unexpected", async (_, error, lines) => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ws = await emptyShop();
    vi.mocked(start).mockRejectedValueOnce(lost());
    await expect(openTicket(real(ws), ticket, "k1")).rejects.toThrow();
    const read = vi.spyOn((await getWorld()).runs, "get");
    read.mockRejectedValueOnce(error);
    nextStart(async () => {
      await owner.query(
        "update cases set state = 'closed' where workspace_id = $1",
        [ws],
      );
      refusedForNobody();
    });
    expect(
      await opened(real(ws), ticket, "k1").finally(() => read.mockRestore()),
    ).toMatchObject({ repeated: true });
    expect(said(log)).toEqual(
      Array(lines).fill([expect.stringContaining("the service refuses")]),
    );
    log.mockRestore();
  });

  test("a service that never answers is logged once, however often it is asked", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const ws = await emptyShop();
    vi.mocked(start).mockRejectedValueOnce(lost());
    await expect(openTicket(real(ws), ticket, "k1")).rejects.toThrow();
    const read = vi.spyOn((await getWorld()).runs, "get");
    read.mockRejectedValue(new Error("the service refuses"));
    nextStart(async () => refusedForNobody());
    await expect(openTicket(real(ws), ticket, "k1"))
      .rejects.toThrow("already in use")
      .finally(() => read.mockRestore());
    expect(said(log)).toEqual([
      [expect.stringContaining("the service refuses")],
    ]);
    log.mockRestore();
  });

  test.each([
    ["a shop", real],
    ["a guest's shop, which forgets its runs", guest],
  ])("%s: the run ends between the repeat's look and its start: no second run", async (_, as) => {
    const ws = await emptyShop();
    const { runId, letGo } = await diedAfterStart(as(ws));
    try {
      nextStart(async (go) => {
        await letGo();
        await takenOver(ws, runId);
        return go();
      });
      expect(await opened(as(ws), ticket, "k1")).toMatchObject({
        repeated: true,
      });
    } finally {
      await letGo();
    }
    // Both tries to start gave nobody a run: the first died, the second was refused.
    expect(await runsOf(ws)).toEqual({ tried: 2, ids: [] });
    const after = await look(ws);
    expect(after.cases).toMatchObject([{ state: "taken_over", runId }]);
    expect(after.asks).toHaveLength(1);
  });

  test("a repeat while a person has it, and after it ended, starts nothing", async () => {
    const ws = await emptyShop();
    const first = await opened(real(ws), ticket, "k1");
    const { runId } = (await look(ws)).cases[0];
    const again = { caseId: first.caseId, repeated: true };
    await asked(ws);
    expect(await openTicket(real(ws), ticket, "k1")).toEqual(again);
    await takenOver(ws, runId as string);
    expect(await openTicket(real(ws), ticket, "k1")).toEqual(again);
    // Also when nobody wrote down its run: the state alone says it is over.
    for (const state of ["taken_over", "closed", "in_doubt", "waiting"]) {
      await owner.query(
        "update cases set run_id = null, state = $2 where workspace_id = $1",
        [ws, state],
      );
      expect(await openTicket(real(ws), ticket, "k1")).toEqual(again);
    }
    // And at work with a run that is written down, it needs no other.
    await owner.query(
      "update cases set run_id = $2, state = 'working' where workspace_id = $1",
      [ws, runId],
    );
    expect(await openTicket(real(ws), ticket, "k1")).toEqual(again);
    expect((await runsOf(ws)).tried).toBe(1);
    expect((await look(ws)).asks).toHaveLength(1);
  });
});

test("the run started but could not be written down: the ticket is open all the same", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ws = await emptyShop();
  nextStart(thenNoDatabase);
  expect(await opened(real(ws), ticket, "k1")).toMatchObject({
    repeated: false,
  });
  expect(said(log)).toEqual([[expect.stringContaining("connection lost")]]);
  log.mockRestore();
  await asked(ws);
  expect((await look(ws)).cases).toMatchObject([{ runId: null }]);
});

test("a sample whose run started is not given to a person because that was not written down", async () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const ws = await emptyShop();
  nextStart(thenNoDatabase);
  await startSampleCase(member(ws), "asks");
  log.mockRestore();
  await until(async () =>
    expect(await look(ws)).toMatchObject({
      cases: [{ state: "waiting" }],
      asks: [{ rule: "late_parcel" }],
    }),
  );
});

describe("a ticket", () => {
  test("from a customer of the shop, with a key but the model off: a person is asked", async () => {
    const ws = await emptyShop();
    const { caseId } = await opened(real(ws), ticket, "k1");
    await asked(ws);
    expect(clients).not.toHaveBeenCalled();
    const [stored] = await withWorkspace(ws, (tx) =>
      tx.select().from(cases).where(eq(cases.id, caseId)),
    );
    expect(stored).toMatchObject({
      customerId: "c1",
      fromEmail: ticket.from,
      subject: ticket.subject,
      message: ticket.message,
      replay: null,
      idempotencyKey: "k1",
    });
    const told = await withWorkspace(ws, (tx) => story(tx, caseId, member(ws)));
    expect(told?.entries.map((e) => e.text)).toEqual([
      "Arrived through the API",
      "Asked: no model is connected",
    ]);
    expect(told?.entries[0].at).toEqual(stored.createdAt);
  });

  test("a sample does not say it arrived through the API", async () => {
    const ws = await emptyShop();
    const made = await startSampleCase(member(ws), "asks");
    if (made === "full") throw new Error("full");
    await until(async () => expect((await look(ws)).asks).toHaveLength(1));
    const told = await withWorkspace(ws, (tx) =>
      story(tx, made.caseId, member(ws)),
    );
    expect(told?.entries.length).toBeGreaterThan(1);
    expect(told?.entries.map((e) => e.text)).not.toContain(
      "Arrived through the API",
    );
    // Its run is written down like a ticket's.
    expect((await look(ws)).cases).toMatchObject([
      { runId: (await runsOf(ws)).ids[0] },
    ]);
  });

  test.each([
    ["address", { from: "c2@example.com" }],
    ["subject", { subject: "Torn stove" }],
    ["message", { message: "It came torn!" }],
  ])("with another %s under the same key is refused, and changes nothing", async (_, change) => {
    const ws = await emptyShop();
    await opened(real(ws), ticket, "k1");
    await asked(ws);
    const before = await look(ws);
    expect(await openTicket(real(ws), { ...ticket, ...change }, "k1")).toBe(
      "key_reused",
    );
    expect(await look(ws)).toEqual(before);
    expect((await runsOf(ws)).tried).toBe(1);
  });

  test("two different ones under one key at once: one is opened, one is refused", async () => {
    const ws = await emptyShop();
    const both = await Promise.all([
      openTicket(real(ws), ticket, "k1"),
      openTicket(real(ws), { ...ticket, subject: "Torn stove" }, "k1"),
    ]);
    expect(both.filter((t) => t === "key_reused")).toHaveLength(1);
    expect((await look(ws)).cases).toHaveLength(1);
  });

  test("the same key in two shops makes two cases, another key a second one", async () => {
    const [one, two] = [await emptyShop(), await emptyShop()];
    const first = await opened(real(one), ticket, "k1");
    const other = await opened(real(two), ticket, "k1");
    const second = await opened(real(one), ticket, "k2");
    expect([first, other, second].map((t) => t.repeated)).toEqual([
      false,
      false,
      false,
    ]);
    expect((await look(one)).cases.map((c) => c.id).sort()).toEqual(
      [first.caseId, second.caseId].sort(),
    );
    expect((await look(two)).cases.map((c) => c.id)).toEqual([other.caseId]);
  });

  test("keeps an emoji and its line breaks, so its repeat is the same ticket", async () => {
    const ws = await emptyShop();
    const odd = {
      ...ticket,
      subject: "Torn \u{1f622}",
      message: "  Line one\r\nline two\t\u{1f469}\u200d\u{1f4bb} e\u0301 \n",
    };
    const { caseId } = await opened(real(ws), odd, "k1");
    expect(await openTicket(real(ws), odd, "k1")).toEqual({
      caseId,
      repeated: true,
    });
  });
});

describe("finished by hand", () => {
  const refund: Proposal = {
    action: "refund",
    orderNumber: 10001,
    lines: [
      { lineId: "o1-stove", quantity: 1 },
      { lineId: "o1-hat", quantity: 1 },
    ],
    amountCents: 6300,
    clauses: [],
    reply: "We have refunded one stove and the hat.",
  };
  const factsNow = (ws: string) =>
    withWorkspace(ws, (tx) =>
      factsOf(tx, "case1", refund.orderNumber as number),
    );
  const finish = async (
    ws: string,
    askId: string,
    proposal: Proposal,
    facts?: Facts,
  ) =>
    answerAsk(member(ws), askId, {
      choice: "change",
      proposal,
      seenHash: "",
      facts: facts ?? (await factsNow(ws)),
    });
  const sent = async () => {
    const ws = await emptyShop();
    const { caseId } = await opened(real(ws), ticket, "k1");
    return { ws, caseId, ask: await asked(ws) };
  };
  const seenByShop = (ws: string, caseId: string) =>
    withWorkspace(ws, (tx) => apiCase(tx, caseId));

  test("it closes with the action and the reply, which the shop's own system can read", async () => {
    const { ws, caseId, ask } = await sent();
    expect(ask).toMatchObject({
      question: "No model is connected here, so this one is yours.",
    });
    // Two people at once: one of them has it.
    const both = await Promise.all([
      finish(ws, ask.id, refund),
      finish(ws, ask.id, { ...refund, amountCents: 100 }),
    ]);
    expect(both.filter((r) => typeof r === "object" && r.ok)).toHaveLength(1);
    const amountCents =
      typeof both[0] === "object" && both[0].ok ? refund.amountCents : 100;
    await until(async () =>
      expect(await seenByShop(ws, caseId)).toMatchObject({
        state: "closed",
        action: { type: "refund", orderNumber: 10001, amountCents },
        reply: refund.reply,
        question: null,
      }),
    );
    const { rows } = await owner.query(
      "select lines, amount_cents from shop_actions where workspace_id = $1",
      [ws],
    );
    expect(rows).toEqual([{ lines: refund.lines, amount_cents: amountCents }]);
    expect((await look(ws)).asks).toHaveLength(1);
  });

  test("an order that changed meanwhile stops the answer and leaves the question as it is", async () => {
    const { ws, caseId, ask } = await sent();
    const saw = await factsNow(ws);
    await withWorkspace(ws, (tx) =>
      tx.insert(shopActions).values({
        workspaceId: ws,
        id: "other",
        caseId: null,
        orderId: "o1",
        kind: "store_credit",
        amountCents: 6300,
        lines: [],
      }),
    );
    expect(await finish(ws, ask.id, refund, saw)).toMatchObject({
      ok: false,
      why: "order_changed",
      changes: ["$63.00 in store credit was given."],
    });
    // A run that was woken would have put the question again by then.
    await new Promise((r) => setTimeout(r, 4_000));
    expect((await look(ws)).asks).toEqual([ask]);
    expect(await finish(ws, ask.id, refund)).toEqual({ ok: true });
    await until(async () =>
      expect(await seenByShop(ws, caseId)).toMatchObject({ state: "closed" }),
    );
  });

  test("undone, it is asked about with their own words, and a no would be read by nobody", async () => {
    const { ws, caseId, ask } = await sent();
    expect(await finish(ws, ask.id, refund)).toEqual({ ok: true });
    expect(await undo(member(ws), ask.id)).toBe("undone");
    const again = await until(async () => {
      const found = (await look(ws)).asks.find((a) => a.id !== ask.id);
      expect(found).toMatchObject({ rule: "undone" });
      return found as { id: string };
    });
    const detail = await withWorkspace(ws, (tx) =>
      askDetail(tx, again.id, true),
    );
    expect(detail).toMatchObject({
      proposal: { ...refund, author: "u1" },
      onlyAPerson: true,
    });
    expect(
      await answerAsk(member(ws), again.id, {
        choice: "decline",
        reason: "No",
      }),
    ).toMatchObject({ ok: false, why: "refused" });
    expect(await seenByShop(ws, caseId)).toMatchObject({
      state: "waiting",
      action: null,
      reply: null,
    });
    expect(
      await answerAsk(member(ws), again.id, {
        choice: "approve",
        proposalHash: detail?.proposal?.hash ?? "",
      }),
    ).toEqual({ ok: true });
    await until(async () =>
      expect(await seenByShop(ws, caseId)).toMatchObject({ state: "closed" }),
    );
  });
});

test("while the plan is full its open cases go on: an answer, an undo and a new answer", async () => {
  const ws = await emptyShop();
  const { caseId } = await opened(real(ws), ticket, "k1");
  const ask = await asked(ws);
  await past(ws, 49, { done: new Date() });
  const used = () => withWorkspace(ws, (tx) => usage(tx, new Date()));
  const full = async () =>
    expect(await openTicket(real(ws), ticket, "k2")).toMatchObject({
      refused: "plan_full",
    });
  expect(await used()).toEqual({ closed: 49, open: 1 });
  await full();
  const facts = await withWorkspace(ws, (tx) => factsOf(tx, "case1", 10001));
  const proposal: Proposal = {
    action: "refund",
    orderNumber: 10001,
    lines: [{ lineId: "o1-hat", quantity: 1 }],
    amountCents: 2400,
    clauses: [],
    reply: "We have refunded the hat.",
  };
  const answer = { choice: "change", proposal, seenHash: "", facts } as const;
  expect(await answerAsk(member(ws), ask.id, answer)).toEqual({ ok: true });
  expect(await undo(member(ws), ask.id)).toBe("undone");
  const again = await until(async () => {
    const found = (await look(ws)).asks.find((a) => a.rule === "undone");
    expect(found).toBeDefined();
    return found as { id: string };
  });
  // What was undone went nowhere, so it is still one open case.
  expect(await used()).toEqual({ closed: 49, open: 1 });
  await full();
  const detail = await withWorkspace(ws, (tx) => askDetail(tx, again.id, true));
  expect(
    await answerAsk(member(ws), again.id, {
      choice: "approve",
      proposalHash: detail?.proposal?.hash ?? "",
    }),
  ).toEqual({ ok: true });
  await until(async () =>
    expect(await used()).toEqual({ closed: 50, open: 0 }),
  );
  await full();
  expect(await openTicket(real(ws), ticket, "k1")).toEqual({
    caseId,
    repeated: true,
  });
  expect((await runsOf(ws)).tried).toBe(1);
  // Samples are for trying out: they go on, and count nowhere.
  const made = await startSampleCase(member(ws), "asks");
  expect(made).not.toBe("full");
  expect(await used()).toEqual({ closed: 50, open: 0 });
  await until(async () =>
    expect((await look(ws)).asks.some((a) => a.rule === "late_parcel")).toBe(
      true,
    ),
  );
});

/** Cases a shop already has, as rows alone. */
const fill = (ws: string, n: number, sample = false) =>
  withWorkspace(ws, (tx) =>
    tx.insert(cases).values(
      Array.from({ length: n }, (_, i) => ({
        workspaceId: ws,
        id: `${sample ? "sample" : "ticket"}${i}`,
        fromEmail: "c1@example.com",
        subject: "Help",
        message: "Please help.",
        state: "closed" as const,
        replay: sample ? { sample: "asks" as const, turns: [] } : null,
      })),
    ),
  );

describe("a guest's shop", () => {
  test("holds ten cases, samples counted: the 11th is refused, a repeat is not", async () => {
    const ws = await emptyShop();
    const { caseId } = await opened(guest(ws), ticket, "k1");
    await fill(ws, 5, true);
    await fill(ws, 3);
    const tenth = await opened(guest(ws), ticket, "k10");
    expect(guestLimits.cases).toBe(10);
    expect(await openTicket(guest(ws), ticket, "k11")).toBe("shop_full");
    expect(await openTicket(guest(ws), ticket, "k1")).toEqual({
      caseId,
      repeated: true,
    });
    expect(await openTicket(guest(ws), ticket, "k10")).toEqual({
      ...tenth,
      repeated: true,
    });
    // A key that is taken says so, also when there is no room.
    expect(
      await openTicket(guest(ws), { ...ticket, subject: "Other" }, "k1"),
    ).toBe("key_reused");
    expect((await look(ws)).cases).toHaveLength(10);
    // The bound is a guest's alone.
    expect(await openTicket(real(ws), ticket, "k11")).toMatchObject({
      repeated: false,
    });
  });

  test("a repeat in a full shop still gives the case its run", async () => {
    const ws = await emptyShop();
    vi.mocked(start).mockRejectedValueOnce(lost());
    await expect(openTicket(guest(ws), ticket, "k1")).rejects.toThrow();
    await fill(ws, 9);
    expect(await opened(guest(ws), ticket, "k1")).toMatchObject({
      repeated: true,
    });
    expect((await runsOf(ws)).ids).toHaveLength(1);
  });

  test("a ticket and a sample at once want the last place: one gets it", async () => {
    const ws = await emptyShop();
    await fill(ws, 9);
    // With two connections ready the two really run side by side.
    await Promise.all([look(ws), look(ws)]);
    const both = await Promise.all([
      openTicket(guest(ws), ticket, "k1"),
      startSampleCase({ ...member(ws), guest: true }, "asks"),
    ]);
    expect(both.filter((t) => typeof t === "string")).toHaveLength(1);
    expect((await look(ws)).cases).toHaveLength(10);
  });

  test("what its run was told is deleted when it ends, a real shop's is kept", async () => {
    for (const [as, kept] of [
      [guest, false],
      [real, true],
    ] as const) {
      const ws = await emptyShop();
      await opened(as(ws), ticket, "k1");
      const [{ runId }] = (await look(ws)).cases;
      await takenOver(ws, runId as string);
      const { input } = await (await getWorld()).runs.get(runId as string);
      expect(input !== undefined).toBe(kept);
    }
  });
});

test("the lock is the one the samples take", async () => {
  const ws = await emptyShop();
  const taken = Promise.withResolvers<void>();
  const done = Promise.withResolvers<void>();
  const sample = withWorkspace(ws, async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('samples:' || ${ws}))`,
    );
    taken.resolve();
    await done.promise;
  });
  await taken.promise;
  const ticketed = opened(real(ws), ticket, "k1");
  const early = await Promise.race([
    ticketed,
    new Promise<"waits">((late) => setTimeout(() => late("waits"), 1000)),
  ]);
  done.resolve();
  await sample;
  expect(early).toBe("waits");
  expect((await ticketed).repeated).toBe(false);
});
