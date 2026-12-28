import { inspect } from "node:util";
import { eq, sql } from "drizzle-orm";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { RetryableError } from "workflow";
import { openCase } from "@/agent/cases";
import { type Choice, openAsk } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import { withWorkspace } from "@/db/client";
import {
  asks,
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { beforeSending } from "@/flows/before-crew";
import { caseFlow } from "@/flows/case";
import { answerAsk, undo } from "@/flows/start";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { setStopped } from "@/shop/stop";
import { executionIn, look, noteOf, paymentOf } from "@/shopify/act";
import type { Ask } from "@/shopify/calls";
import { copyFor } from "@/shopify/copy";
import { amountOf } from "@/shopify/order";
import { refundAtShopify, WORDS } from "../e2e/shopify-stand-in";
import { crew } from "./helpers/crew";
import { owner } from "./helpers/db";
import { amount, orderAtShopify, plain } from "./helpers/shopify";

const shopify = await vi.hoisted(async () =>
  (await import("./helpers/shopify")).startShopify(),
);
// Without the workflow plugin a run and its steps are plain functions. Whoever
// is asked answers with the next of these, and a held run is resumed at once.
const answers: ((askId: string) => Promise<unknown>)[] = [];
vi.mock("workflow", async (real) => ({
  ...(await real<typeof import("workflow")>()),
  sleep: async () => {},
  getStepMetadata: () => ({ attempt: 1 }),
  createHook: ({ token }: { token: string }) => ({
    getConflict: async () => null,
    dispose: () => {},
    // biome-ignore lint/suspicious/noThenProperty: a hook is awaited
    then: (done: (value: unknown) => void, failed: (e: unknown) => void) =>
      (token.startsWith("ask:")
        ? (answers.shift()?.(token.slice("ask:".length)) ??
          new Promise(() => {}))
        : token.startsWith("resume:")
          ? Promise.resolve()
          : new Promise(() => {})
      ).then(done, failed),
  }),
}));
// And a wake finds nobody.
vi.mock("workflow/api", async (real) => ({
  ...(await real<typeof import("workflow/api")>()),
  resumeHook: vi.fn(async () => {}),
}));
// The waits between two looks, a hundred times shorter.
vi.mock("node:timers/promises", async (real) => {
  const timers = await real<typeof import("node:timers/promises")>();
  return {
    ...timers,
    setTimeout: ((ms = 0, ...more) =>
      timers.setTimeout(
        ms >= 1_000 ? ms / 100 : ms,
        ...more,
      )) as typeof timers.setTimeout,
  };
});
// The owner's switch would stop the stores of the tests beside this one.
const site = vi.hoisted(() => ({ stopped: false }));
vi.mock("@/shop/site-stop", () => ({ siteStopped: async () => site.stopped }));

/** All that was logged, and every error that a call gave. */
let printed: unknown[];
beforeEach(() => {
  printed = [];
  for (const how of ["error", "warn", "info", "log"] as const)
    vi.spyOn(console, how).mockImplementation((...line) => {
      printed.push(line);
    });
});
afterEach(() => {
  site.stopped = false;
  vi.restoreAllMocks();
  const text = inspect(printed, { depth: 9 });
  for (const secret of [WORDS, "mara", "Mara", "shpat_", "tent", "4242"])
    expect(text.includes(secret), `prints ${secret}`).toBe(false);
});
afterAll(() => shopify.close());

type Order = ReturnType<typeof orderAtShopify>;
const refundHat: Proposal = {
  action: "refund",
  orderNumber: 1007,
  lines: [{ lineId: "100702", quantity: 1 }],
  amountCents: 2333,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
/** All of an order that was not sent yet, so nothing is left to give back. */
const refundAll: Proposal = {
  ...refundHat,
  lines: [
    { lineId: "100702", quantity: 2 },
    { lineId: "100701", quantity: 1 },
  ],
  amountCents: 14886,
};
const reply: Proposal = {
  action: "reply_only",
  orderNumber: 1007,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "We are looking into it.",
};

/** A connected store with this order, and a ticket of who placed it. */
async function store(order: Order = orderAtShopify()) {
  const shop = await shopify.ready();
  const { workspaceId, admin, it } = shop;
  it.orders = [order];
  const within = <T>(work: Parameters<typeof withWorkspace<T>>[1]) =>
    withWorkspace(workspaceId, work);
  const ticket = () =>
    within((tx) =>
      openCase(tx, {
        fromEmail: "mara@example.com",
        subject: "Torn hat",
        message: "My hat came torn.",
      }),
    );
  const caseId = await ticket();
  await copyFor(workspaceId, caseId);

  /** Puts a question about this, as the run does. */
  const ask = (p: Proposal, about = caseId) =>
    within(async (tx) => {
      const made = await saveProposal(tx, about, p, "crew");
      const { id } = await openAsk(tx, {
        caseId: about,
        proposalId: made.id,
        rule: "real_shop",
        question: "Go ahead?",
        found: [],
        wouldDo: "",
      });
      return { id, proposalId: made.id, hash: made.hash };
    });
  type Asked = Awaited<ReturnType<typeof ask>>;
  /** The same proposal once more, as after one that did not go out. */
  const askAgain = ({ proposalId, hash }: Asked) =>
    within(async (tx) => {
      const { id } = await openAsk(tx, {
        caseId,
        proposalId,
        rule: "unable",
        question: "What should happen?",
        found: [],
        wouldDo: "",
      });
      return { id, proposalId, hash };
    });
  const answer = (askId: string, c: Choice) => answerAsk(admin, askId, c);
  const yes = async (asked: Asked) => {
    const { id, hash } = asked;
    expect(await answer(id, { choice: "approve", proposalHash: hash })).toEqual(
      { ok: true },
    );
    it.calls = [];
    return asked;
  };
  /** Carries it out as the step does, but for the copy before it. */
  const send = (
    { id, proposalId }: { id: string | null; proposalId: string },
    lastTry = false,
  ) => execute(workspaceId, proposalId, undefined, id, null, lastTry);
  const later = async (asked: Parameters<typeof send>[0]) => {
    const e = await send(asked).then(
      (outcome) => outcome,
      (e) => e,
    );
    expect(e).toBeInstanceOf(RetryableError);
    printed.push(e);
  };
  const row = async (proposalId: string) => {
    const [found] = await within((tx) =>
      tx.select().from(executions).where(eq(executions.proposalId, proposalId)),
    );
    return found;
  };
  return {
    ...shop,
    order,
    caseId,
    in: within,
    ticket,
    ask,
    askAgain,
    answer,
    yes,
    send,
    /** One try, after which the step has to come again. */
    later,
    row,
    approved: async (p: Proposal = refundHat) => yes(await ask(p)),
    copy: () => copyFor(workspaceId, caseId),
    /**
     * As if the first request had gone out so long before. The key holds that
     * time, so Shopify's memory of it moves along.
     */
    age: async ({ proposalId }: Asked, seconds: number) => {
      const before = await row(proposalId);
      await owner.query(
        `update executions set sent_at = sent_at - make_interval(secs => $2)
         where workspace_id = $1 and sent_at is not null`,
        [workspaceId, seconds],
      );
      const after = await row(proposalId);
      const key = (r: typeof before) => `${r.id}:${+(r.sentAt ?? 0)}`;
      const kept = it.keys[key(before)];
      if (kept) it.keys[key(after)] = kept;
    },
    look: () =>
      within(async (tx) => {
        const [c] = await tx
          .select({ state: cases.state, reply: cases.reply })
          .from(cases)
          .where(eq(cases.id, caseId));
        const [o] = await tx
          .select({ refunded: shopOrders.refundedCents })
          .from(shopOrders);
        const done = await tx
          .select({
            cents: shopActions.amountCents,
            caseId: shopActions.caseId,
            executionId: shopActions.executionId,
          })
          .from(shopActions)
          .orderBy(shopActions.id);
        const all = await tx
          .select({ state: executions.state })
          .from(executions)
          .orderBy(executions.createdAt);
        return {
          ...c,
          refundedInCopy: o.refunded,
          actions: done,
          executions: all.map((e) => e.state),
          asked: it.refunds.length,
          refunds: order.refunds.length,
        };
      }),
  };
}
type Store = Awaited<ReturnType<typeof store>>;

/** Staff give this much back in Shopify, for one hat. */
function byStaff(order: Order, text: string, note: string | null = null) {
  order.displayFinancialStatus = "PARTIALLY_REFUNDED";
  order.totalRefundedSet = amount(text);
  const lines = [{ lineId: "100702", quantity: 1 }];
  order.refunds.push(
    refundAtShopify(
      900 + order.refunds.length,
      text,
      ["SUCCESS"],
      lines,
      note,
    ) as Order["refunds"][number],
  );
}
/** Shopify's time for an answer is over at once. */
function soon() {
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    real(ms === 8_000 ? 400 : ms),
  );
}
const until = (check: () => void) =>
  vi.waitFor(check, { timeout: 10_000, interval: 10 });
/** What every refund that went out once looks like. */
const wentOut = (executionId: string, caseId: string) => ({
  state: "closed",
  reply: refundHat.reply,
  refundedInCopy: 2333,
  actions: [{ cents: 2333, caseId, executionId }],
  executions: ["done"],
  refunds: 1,
});

describe("a refund that a person approved", () => {
  test("goes to the payment, for those items and that amount, with its note and key, and closes the case", async () => {
    const s = await store();
    const asked = await s.approved({
      ...refundHat,
      // One item on two lines of the draft, out of order.
      lines: [
        { lineId: "100702", quantity: 1 },
        { lineId: "100701", quantity: 1 },
        { lineId: "100702", quantity: 1 },
      ],
      amountCents: 14005,
    });
    expect(await s.send(asked)).toBe("done");
    const { id, sentAt } = await s.row(asked.proposalId);
    expect(s.it.calls).toEqual([
      "Payment",
      "Refund",
      "Acted",
      "Sender",
      "OneOrder",
    ]);
    const orderId = "gid://shopify/Order/100700";
    expect(s.it.refunds).toEqual([
      {
        key: `${id}:${+(sentAt as Date)}`,
        orderId,
        note: `Shepley ${id}`,
        notify: false,
        refundLineItems: [
          {
            lineItemId: "gid://shopify/LineItem/100702",
            quantity: 2,
            restockType: "NO_RESTOCK",
          },
          {
            lineItemId: "gid://shopify/LineItem/100701",
            quantity: 1,
            restockType: "NO_RESTOCK",
          },
        ],
        transactions: [
          {
            orderId,
            // The capture, and neither the authorization nor the failed try.
            parentId: "gid://shopify/OrderTransaction/100702",
            kind: "REFUND",
            gateway: "shopify_payments",
            amount: "140.05",
          },
        ],
      },
    ]);
    expect(await s.look()).toEqual({
      ...wentOut(id, s.caseId),
      refundedInCopy: 14005,
      actions: [{ cents: 14005, caseId: s.caseId, executionId: id }],
      asked: 1,
    });
    // The step that is only run again finds it done, and asks nobody.
    s.it.calls = [];
    expect(await s.send(asked)).toBe("done");
    expect(s.it.calls).toEqual([]);
  });

  test("two people approve in two tabs, and the step runs twice at once: one refund", async () => {
    const s = await store();
    const asked = await s.ask(refundHat);
    const approve = { choice: "approve", proposalHash: asked.hash } as const;
    const said = await Promise.all([
      s.answer(asked.id, approve),
      s.answer(asked.id, approve),
    ]);
    expect(said.filter((r) => typeof r === "object" && r.ok)).toHaveLength(1);
    expect(said).toContainEqual(expect.objectContaining({ why: "answered" }));
    // Both have read the payment before either says that it sends.
    s.it.held = ["Payment"];
    s.it.calls = [];
    const steps = Promise.allSettled([s.send(asked), s.send(asked)]);
    await until(() => expect(s.it.calls).toEqual(["Payment", "Payment"]));
    s.it.held = [];
    await steps;
    const { id } = await s.row(asked.proposalId);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 1 });
    expect(await s.send(asked)).toBe("done");
    expect(await s.look()).toMatchObject({ asked: 1, refunds: 1 });
  });

  test("two steps at once, long after a first request that nobody heard of: one refund", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    await s.age(asked, 31);
    s.it.held = ["Refund"];
    s.it.calls = [];
    const steps = Promise.allSettled([s.send(asked), s.send(asked)]);
    await until(() =>
      expect(s.it.calls.filter((c) => c === "Refund")).toHaveLength(2),
    );
    s.it.held = [];
    await steps;
    const { id } = await s.row(asked.proposalId);
    if ((await s.look()).state !== "closed") await s.send(asked);
    expect(await s.look()).toMatchObject(wentOut(id, s.caseId));
    expect(new Set(s.it.refunds.map((r) => r.key)).size).toBe(1);
  });

  test("the answer to a refund is lost, and the step runs again: one refund", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on = { Refund: ["lost"], Acted: [503] };
    await s.later(asked);
    expect(await s.look()).toMatchObject({
      state: "working",
      executions: ["pending"],
      asked: 1,
      refunds: 1,
    });
    s.it.calls = [];
    expect(await s.send(asked)).toBe("done");
    const { id } = await s.row(asked.proposalId);
    // Nothing is sent again, and the total is Shopify's own.
    expect(s.it.calls).toEqual(["Acted", "Sender", "OneOrder"]);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 1 });
  });

  test("its answer is lost, but a look finds it at once: done on the first try", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["lost"];
    expect(await s.send(asked)).toBe("done");
    expect(await s.look()).toMatchObject({ state: "closed", asked: 1 });
  });

  test("the connection breaks before Shopify heard of it: sent again after 30 seconds, with the same key and words", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    const { sentAt } = await s.row(asked.proposalId);
    expect(sentAt).not.toBeNull();
    // Another attempt may be at it right now.
    await s.age(asked, 28);
    s.it.calls = [];
    await s.later(asked);
    expect(s.it.calls).toEqual(["Acted"]);
    await s.age(asked, 3);
    const { id, sentAt: first } = await s.row(asked.proposalId);
    expect(await s.send(asked)).toBe("done");
    expect(s.it.refunds.map((r) => r.key)).toEqual([`${id}:${+(first ?? 0)}`]);
    expect((await s.row(asked.proposalId)).sentAt).toEqual(first);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 1 });
  });

  test("Shopify acts after we gave up waiting, while the second request is there: one refund", async () => {
    const s = await store();
    const asked = await s.approved();
    soon();
    s.it.held = ["Refund"];
    await s.later(asked);
    await s.age(asked, 31);
    s.it.calls = [];
    const second = s.later(asked);
    // The second is told that the first is still running.
    await until(() => expect(s.it.refunds).toHaveLength(2));
    await second;
    expect(s.order.refunds).toHaveLength(0);
    s.it.held = [];
    await until(() => expect(s.order.refunds).toHaveLength(1));
    expect(await s.send(asked)).toBe("done");
    const { id } = await s.row(asked.proposalId);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 2 });
    const [one, two] = s.it.refunds;
    expect({ ...two, key: "" }).toEqual({ ...one, key: "" });
  });

  test("Shopify answers with a user error to the second try, although the first went through: done", async () => {
    const s = await store();
    const asked = await s.approved(refundAll);
    soon();
    s.it.held = ["Refund"];
    await s.later(asked);
    await s.age(asked, 31);
    // And it has forgotten the key, so the second one finds nothing left.
    s.it.keys = {};
    vi.restoreAllMocks();
    const second = s.send(asked);
    await until(() => expect(s.it.refunds).toHaveLength(2));
    s.it.held = [];
    expect(await second).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
    expect(await s.look()).toMatchObject({
      state: "closed",
      refundedInCopy: 14886,
      executions: ["done"],
    });
  });

  test("a user error to a repeated request is never taken for a refusal", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard", "refused", "refused"];
    await s.later(asked);
    await s.age(asked, 31);
    await s.later(asked);
    expect((await s.row(asked.proposalId)).state).toBe("pending");
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect(await s.look()).toMatchObject({
      state: "in_doubt",
      executions: ["in_doubt"],
      refunds: 0,
    });
    expect((await s.row(asked.proposalId)).sentAt).not.toBeNull();
    // It stays so, and nothing more is sent.
    const { length } = s.it.refunds;
    expect(await s.send(asked)).toBe("in_doubt");
    expect(s.it.refunds).toHaveLength(length);
  });

  test("a user error at the first try is told in Shopify's words, and approved again it has a new key", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["refused"];
    expect(await s.send(asked)).toEqual({
      refused: `Shopify said: ${WORDS}`,
    });
    expect(await s.row(asked.proposalId)).toMatchObject({
      state: "refused",
      sentAt: null,
    });
    expect(await s.look()).toMatchObject({ state: "working", refunds: 0 });
    // The step that is only run again has the general words.
    expect(await s.send(asked)).toBe("refused");
    expect(s.it.refunds).toHaveLength(1);

    const again = await s.yes(await s.askAgain(asked));
    expect(await s.send(again)).toBe("done");
    const [one, two] = s.it.refunds.map((r) => r.key);
    expect(two).not.toBe(one);
    expect(await s.look()).toMatchObject({ state: "closed", refunds: 1 });
  });

  test("a user error that came late, when another try may be out: nobody says refused", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["refused"];
    // As if this server had stood still for 31 seconds after it wrote that down.
    const name = `late_${s.workspaceId.replace(/\W/g, "_")}`;
    await owner.query(
      `create function ${name}() returns trigger language plpgsql as
         $$ begin new.sent_at := new.sent_at - interval '31 seconds'; return new; end $$;
       create trigger ${name} before update on executions for each row
         when (old.sent_at is null and new.sent_at is not null
           and new.workspace_id = '${s.workspaceId}') execute function ${name}()`,
    );
    try {
      await s.later(asked);
    } finally {
      await owner.query(`drop function ${name} cascade`);
    }
    expect(s.it.refunds).toHaveLength(1);
    expect((await s.row(asked.proposalId)).state).toBe("pending");
  });

  test("a refund is made, an error stands beside it, and the first look finds nothing: done", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["both"];
    s.it.late = 1;
    expect(await s.send(asked)).toBe("done");
    const { id } = await s.row(asked.proposalId);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 1 });
  });

  test("the same, and it never shows: in doubt, never refused", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["both"];
    s.it.late = 99;
    await s.later(asked);
    expect(s.it.calls.filter((c) => c === "Acted")).toHaveLength(4);
    await s.age(asked, 31);
    await s.later(asked);
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect(await s.look()).toMatchObject({
      state: "in_doubt",
      executions: ["in_doubt"],
      refunds: 1,
    });
    expect((await s.row(asked.proposalId)).sentAt).not.toBeNull();
  });

  const no = { refund: null, userErrors: [{ message: "No." }] };
  const made = { refund: { id: "gid://shopify/Refund/1" }, userErrors: [] };
  const coded = (code: string, refundCreate: object | null) => ({
    data: { refundCreate },
    errors: [{ message: "No.", extensions: { code } }],
  });
  // One after another, for as often as it is asked. Money can have moved after
  // each first one, whatever stands beside it or comes later.
  test.each<[string, unknown[], string]>([
    [
      "a refund without an id",
      [{ data: { refundCreate: { ...no, refund: {} } } }],
      "later",
    ],
    [
      "an error without words",
      [{ data: { refundCreate: { ...no, userErrors: [{ message: "" }] } } }],
      "later",
    ],
    [
      "two errors without words",
      [
        {
          data: {
            refundCreate: {
              ...no,
              userErrors: [{ message: "" }, { message: " " }],
            },
          },
        },
      ],
      "later",
    ],
    [
      "no refund and no error",
      [{ data: { refundCreate: { ...no, userErrors: [] } } }],
      "later",
    ],
    ["errors beside a refund", [coded("INTERNAL_SERVER_ERROR", made)], "later"],
    ["errors beside a no", [coded("INTERNAL_SERVER_ERROR", no)], "later"],
    [
      "a wait beside a refund, and a no after it",
      [coded("THROTTLED", made), { data: { refundCreate: no } }],
      "later",
    ],
    [
      "a missing right beside a refund",
      [coded("ACCESS_DENIED", made)],
      "in_doubt",
    ],
    ["nothing of the refund", [{ data: { refundCreate: null } }], "later"],
    ["no data", [{ data: null }], "later"],
    [
      "a no without its refund",
      [{ data: { refundCreate: { userErrors: no.userErrors } } }],
      "later",
    ],
    [
      "a refund without its errors",
      [{ data: { refundCreate: { refund: made.refund } } }],
      "later",
    ],
    ["no JSON", ["<html>"], "later"],
  ])("Shopify answers the first request with %s: never refused", async (_, said, ends) => {
    const s = await store();
    const asked = await s.approved();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...given: Parameters<typeof fetch>) => {
      if (!`${given[1]?.body}`.includes("refundCreate(")) return real(...given);
      const next = said.length > 1 ? said.shift() : said[0];
      return new Response(
        typeof next === "string" ? next : JSON.stringify(next),
      );
    });
    try {
      if (ends === "later") await s.later(asked);
      else expect(await s.send(asked)).toBe(ends);
    } finally {
      vi.unstubAllGlobals();
    }
    const row = await s.row(asked.proposalId);
    expect(row.state).toBe(ends === "later" ? "pending" : ends);
    expect(row.sentAt).not.toBeNull();
  });

  test("Shopify says no more than 200 letters", async () => {
    const s = await store();
    const asked = await s.approved({ ...refundHat });
    // An order that is gone from there since the copy has no such words, so
    // they are put in the way of the answer.
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...given: Parameters<typeof fetch>) => {
      const res = await real(...given);
      const text = await res.text();
      return new Response(text.replaceAll(WORDS, "ü".repeat(500)), {
        status: res.status,
      });
    });
    s.it.on.Refund = ["refused"];
    expect(await s.send(asked)).toEqual({
      refused: `Shopify said: ${"ü".repeat(200)}`,
    });
    vi.unstubAllGlobals();
  });
});

describe("what became of the money", () => {
  const paid = (order: Order, status: string) => {
    for (const r of order.refunds)
      for (const t of r.transactions.nodes) t.status = status;
  };

  test("a pending refund is found again after 24 hours: in doubt, nothing sent", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.payments = "PENDING";
    await s.later(asked);
    // It was looked at four times, and it is no refund that was made.
    expect(s.it.calls.filter((c) => c === "Acted")).toHaveLength(4);
    expect(await s.look()).toMatchObject({ state: "working", actions: [] });
    await s.age(asked, 24 * 3_600);
    s.it.keys = {};
    await s.later(asked);
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect(await s.look()).toMatchObject({
      state: "in_doubt",
      reply: null,
      asked: 1,
      refunds: 1,
      actions: [],
    });
  });

  test("the money arrives while we look: done", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.payments = "PENDING";
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toContain("Acted"));
    paid(s.order, "SUCCESS");
    s.order.totalRefundedSet = amount("23.33");
    s.order.displayFinancialStatus = "PARTIALLY_REFUNDED";
    expect(await sending).toBe("done");
  });

  test.each([
    "FAILURE",
    "ERROR",
    "SOMETHING_NEW",
  ])("a payment that ends as %s: in doubt, and not sent again", async (status) => {
    const s = await store();
    const asked = await s.approved();
    s.it.payments = status;
    expect(await s.send(asked)).toBe("in_doubt");
    expect(await s.send(asked)).toBe("in_doubt");
    expect(await s.look()).toMatchObject({ state: "in_doubt", asked: 1 });
  });

  test("nothing is found, and the first request was more than 23 hours ago: in doubt, nothing sent", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    await s.age(asked, 23 * 3_600 + 1);
    s.it.calls = [];
    expect(await s.send(asked)).toBe("in_doubt");
    expect(s.it.calls).toEqual(["Acted"]);
    expect(s.order.refunds).toHaveLength(0);
  });

  test("a few minutes before that it still goes out under its key", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    await s.age(asked, 23 * 3_600 - 120);
    expect(await s.send(asked)).toBe("done");
    expect(s.it.refunds).toHaveLength(1);
  });

  test.each<[string, (order: Order, executionId: string) => void]>([
    [
      "of the same amount at the same moment, without our note",
      (order) => byStaff(order, "23.33"),
    ],
    [
      "with our note and another amount",
      (order, id) => byStaff(order, "20.00", noteOf(id)),
    ],
    [
      "with our note among other words",
      (order, id) => byStaff(order, "23.33", `${noteOf(id)} and more`),
    ],
  ])("a refund by staff %s is not taken for ours", async (_, staff) => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    staff(s.order, (await s.row(asked.proposalId)).id);
    await s.age(asked, 31);
    // The order is not as it was, so ours does not go out beside it. Nor can
    // anyone say that ours surely did not.
    expect(await s.send(asked)).toBe("in_doubt");
    expect(s.order.refunds).toHaveLength(1);
    // The stand-in counts none, as the first one never got there.
    expect(await s.look()).toMatchObject({ state: "in_doubt", asked: 0 });
    await s.copy();
    expect((await s.look()).actions).toEqual([
      { cents: expect.any(Number), caseId: null, executionId: null },
    ]);
  });

  test("ours turns up between the look and the copy: done, though the order changed", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["lost"];
    s.it.on.Acted = [503];
    await s.later(asked);
    await s.age(asked, 31);
    // Hidden for one look, as a request that is still on its way would be.
    const { refunds } = s.order;
    const [mine] = refunds.splice(0);
    s.it.held = ["Sender"];
    s.it.calls = [];
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toContain("Sender"));
    refunds.push(mine);
    s.it.held = [];
    expect(await sending).toBe("done");
    expect(s.it.refunds).toHaveLength(1);
  });

  test("the app is removed after the request: in doubt at once", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on = { Refund: ["lost"], Acted: [503] };
    await s.later(asked);
    s.it.follower = null;
    await shopify.remove(s.address);
    expect(await s.send(asked)).toBe("in_doubt");
  });

  test("the app may not refund: in doubt, as nobody can be sure", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.denied = ["refundCreate"];
    expect(await s.send(asked)).toBe("in_doubt");
    expect(s.it.refunds).toEqual([]);
  });

  test("Shopify stays away after the request: in doubt only on the last try", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on = { Refund: ["lost"], Acted: [503, 503, 503] };
    await s.later(asked);
    await s.later(asked);
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect(await s.look()).toMatchObject({ state: "in_doubt", asked: 1 });
  });

  test("it went through, and the copy after it fails: closed all the same, and the next copy writes it", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Sender = [503];
    expect(await s.send(asked)).toBe("done");
    expect(await s.look()).toMatchObject({
      state: "closed",
      refundedInCopy: 0,
      actions: [],
    });
    await s.copy();
    const { id } = await s.row(asked.proposalId);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 1 });
  });
});

describe("before anything is sent", () => {
  const nothingSent = async (s: Store, proposalId: string) => {
    expect(s.it.refunds).toEqual([]);
    expect((await s.row(proposalId))?.sentAt ?? null).toBeNull();
  };

  test("nobody approved it: refused, and Shopify is not asked", async () => {
    const s = await store();
    const { proposalId } = await s.approved();
    const other = await s.in((tx) =>
      saveProposal(tx, s.caseId, { ...refundHat, reply: "Other." }, "crew"),
    );
    expect(await s.send({ id: null, proposalId })).toBe("refused");
    expect(await s.send({ id: "ask_of_nobody", proposalId })).toBe("refused");
    expect(await s.send({ id: null, proposalId: other.id })).toBe("refused");
    expect(s.it.calls).toEqual([]);
    expect(await s.look()).toMatchObject({ state: "working", executions: [] });
  });

  test("what was sent is looked up whoever asks, and sent again for nobody without an approval", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    await s.age(asked, 31);
    s.it.calls = [];
    await s.later({ ...asked, id: null });
    expect(s.it.calls).toEqual(["Acted"]);
    expect(await s.send(asked)).toBe("done");
    expect(await s.send({ ...asked, id: null })).toBe("refused");
    expect(await s.look()).toMatchObject({ state: "closed", asked: 1 });
  });

  test("staff refund the order in Shopify while the question waits: the old approval does not go out", async () => {
    const s = await store();
    const asked = await s.ask(refundHat);
    byStaff(s.order, "23.33");
    const changes = [
      "$23.33 more was refunded.",
      "1 more of Wool hat was refunded or replaced.",
    ];
    expect(
      await s.answer(asked.id, { choice: "approve", proposalHash: asked.hash }),
    ).toEqual({ ok: false, why: "facts_changed", changes });
    expect(
      (await s.in((tx) => askDetail(tx, asked.id, true)))?.changes,
    ).toEqual(changes);
    await nothingSent(s, asked.proposalId);

    // And between the yes and the refund.
    const t = await store();
    const approved = await t.approved();
    byStaff(t.order, "23.33");
    await t.copy();
    expect(await t.send(approved)).toBe("changed");
    await nothingSent(t, approved.proposalId);
    expect(await t.look()).toMatchObject({
      state: "working",
      executions: ["undone"],
      refunds: 1,
    });
  });

  test("a yes that kept nothing of the order is asked again", async () => {
    const s = await store();
    const asked = await s.approved();
    await owner.query(
      "update case_events set data = data - 'facts' where workspace_id = $1",
      [s.workspaceId],
    );
    expect(await s.send(asked)).toBe("changed");
    await nothingSent(s, asked.proposalId);
  });

  test("the app is removed between the approval and the refund: a person is told so", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.follower = null;
    await shopify.remove(s.address);
    expect(await s.send(asked)).toEqual({
      refused: "Shopify no longer lets Shepley in.",
    });
    await nothingSent(s, asked.proposalId);
    expect(await s.look()).toMatchObject({
      state: "working",
      executions: ["refused"],
    });
  });

  test("Shopify does not answer: tried again, and nothing was sent", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Payment = [503];
    await s.later(asked);
    await nothingSent(s, asked.proposalId);
    expect(await s.send(asked)).toBe("done");
  });

  test.each<[string, (order: Order) => void]>([
    [
      "two payments",
      (o) => o.transactions.push({ ...o.transactions[2], kind: "SALE" }),
    ],
    [
      "none that went through",
      (o) => {
        o.transactions[2].status = "FAILURE";
      },
    ],
    [
      "one of no known kind",
      (o) => {
        o.transactions[2].gateway = null;
      },
    ],
  ])("an order with %s by now: refused", async (_, change) => {
    const s = await store();
    const asked = await s.approved();
    change(s.order);
    expect(await s.send(asked)).toEqual({
      refused: "Shopify shows no single payment that this could go back to.",
    });
    await nothingSent(s, asked.proposalId);
  });

  test("what still cannot be done there is refused", async () => {
    const s = await store();
    const asked = await s.ask({
      ...refundHat,
      action: "store_credit",
      lines: [],
    });
    expect(
      await s.answer(asked.id, { choice: "approve", proposalHash: asked.hash }),
    ).toMatchObject({ why: "refused" });
    expect(await s.send(asked)).toBe("refused");
  });

  test("a run that died between the claim and the request gets a fresh copy, and one that sent does not", async () => {
    const s = await store();
    const asked = await s.approved();
    const before = () =>
      beforeSending(s.workspaceId, asked.proposalId, asked.id, false);
    const calls = async () => {
      s.it.calls = [];
      expect(await before()).toBeNull();
      return s.it.calls;
    };
    // However young the last copy is: it was made a moment ago.
    expect(await calls()).toEqual(["Sender", "OneOrder"]);
    s.it.on.Payment = [503];
    await s.later(asked);
    expect((await s.row(asked.proposalId)).state).toBe("pending");
    expect(await calls()).toEqual(["Sender", "OneOrder"]);
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    expect(await calls()).toEqual([]);
  });

  test("a claim that sent nothing does not block its case", async () => {
    const s = await store();
    const first = await s.approved();
    s.it.on.Payment = [503];
    await s.later(first);
    // The run could not go on, so a person has it, and changes the amount.
    const again = await s.askAgain(first);
    expect(
      await s.answer(again.id, {
        choice: "change",
        proposal: { ...refundHat, amountCents: 2000 },
        seenHash: first.hash,
      }),
    ).toEqual({ ok: true });
    const [{ id }] = await s.in((tx) =>
      tx
        .select({ id: decisions.proposalId })
        .from(decisions)
        .where(eq(decisions.askId, again.id)),
    );
    const second = { id: again.id, proposalId: id as string };
    // The first step wakes up right before the second one says that it sends.
    s.it.held = ["Payment"];
    s.it.calls = [];
    const late = s.send(first);
    await until(() => expect(s.it.calls).toEqual(["Payment"]));
    const sent = s.send(second);
    await until(() => expect(s.it.calls).toEqual(["Payment", "Payment"]));
    s.it.held = [];
    expect(await late).toBe("refused");
    expect(await sent).toBe("done");
    expect(await s.look()).toMatchObject({
      state: "closed",
      refundedInCopy: 2000,
      executions: ["refused", "done"],
      asked: 1,
    });
  });

  test("one that may have gone out does", async () => {
    const s = await store();
    const first = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(first);
    await s.in((tx) => tx.update(cases).set({ state: "waiting" }));
    const second = await s.approved({ ...refundHat, amountCents: 2000 });
    expect(await s.send(second)).toBe("refused");
    const words = await s.in((tx) => {
      return tx.update(cases).set({ state: "waiting" });
    });
    expect(words.rowCount).toBe(1);
    const third = await s.approved(reply);
    expect(await s.send(third)).toBe("refused");
    expect(await s.look()).toMatchObject({ executions: ["pending"], asked: 0 });
  });

  test("a yes can be taken back until it is sent, also where a run died after its claim", async () => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Payment = [503];
    await s.later(asked);
    s.it.held = ["Payment"];
    s.it.calls = [];
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toEqual(["Payment"]));
    expect(await undo(s.admin, asked.id)).toBe("undone");
    s.it.held = [];
    expect(await sending).toBe("undone");
    expect(await s.send(asked)).toBe("undone");
    await nothingSent(s, asked.proposalId);

    const t = await store();
    const sent = await t.approved();
    t.it.on.Refund = ["unheard"];
    await t.later(sent);
    expect(await undo(t.admin, sent.id)).toBe("too_late");
  });
});

describe("while Shepley is stopped", () => {
  const stops: [string, string, (s: Store, on: boolean) => Promise<unknown>][] =
    [
      [
        "for all shops",
        "stopped",
        async (_, on) => {
          site.stopped = on;
        },
      ],
      [
        "by the shop's admin",
        "paused",
        (s, on) => s.in((tx) => setStopped(tx, s.admin, on)),
      ],
    ];

  test.each(stops)("%s, what was never sent waits", async (_, word, stop) => {
    const s = await store();
    const asked = await s.approved();
    await stop(s, true);
    expect(await s.send(asked)).toBe(word);
    expect(s.it.calls).toEqual([]);
    await stop(s, false);
    // It comes between the claim and the request.
    s.it.held = ["Payment"];
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toEqual(["Payment"]));
    await stop(s, true);
    s.it.held = [];
    expect(await sending).toBe(word);
    expect(s.it.refunds).toEqual([]);
    expect((await s.row(asked.proposalId)).sentAt).toBeNull();
    await stop(s, false);
    expect(await s.send(asked)).toBe("done");
  });

  test.each(
    stops,
  )("%s, what was sent is looked up all the same", async (_, __, stop) => {
    const s = await store();
    const asked = await s.approved();
    s.it.on = { Refund: ["lost"], Acted: [503] };
    await s.later(asked);
    await stop(s, true);
    expect(await s.send(asked)).toBe("done");
    const { id } = await s.row(asked.proposalId);
    expect(await s.look()).toEqual({ ...wentOut(id, s.caseId), asked: 1 });
  });

  test.each(
    stops,
  )("%s, what was sent and is not found is not sent again", async (_, word, stop) => {
    const s = await store();
    const asked = await s.approved();
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    await s.age(asked, 31);
    await stop(s, true);
    // The run waits for the shop's own pause to end. The site's stop would say
    // that nothing went out, which nobody knows.
    if (word === "paused") {
      expect(await s.send(asked)).toBe("paused");
      expect(await s.send(asked, true)).toBe("paused");
    } else await s.later(asked);
    expect(s.it.refunds).toEqual([]);
    // It comes while the order is copied for the second request.
    await stop(s, false);
    s.it.held = ["Sender"];
    s.it.calls = [];
    const sending = s.send(asked).catch(() => "later");
    await until(() => expect(s.it.calls).toContain("Sender"));
    await stop(s, true);
    s.it.held = [];
    expect(await sending).toBe(word === "paused" ? "paused" : "later");
    expect(s.it.refunds).toEqual([]);
    if (word === "stopped") {
      expect(await s.send(asked, true)).toBe("in_doubt");
      return;
    }
    await stop(s, false);
    expect(await s.send(asked)).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
  });
});

describe("held at every resume, until a person has it", () => {
  /** A run whose question is approved, and that finds this row of its own. */
  async function heldRun(sentAt: Date | null) {
    const s = await store(plain());
    await s.in((tx) =>
      tx.update(cases).set({ replay: { turns: crew(refundHat) } }),
    );
    answers.push(async (askId) => {
      const [ask] = await s.in((tx) => tx.select().from(asks));
      const proposalId = ask.proposalId ?? "";
      const [p] = await s.in((tx) =>
        tx.select().from(proposals).where(eq(proposals.id, proposalId)),
      );
      expect(
        await s.answer(askId, { choice: "approve", proposalHash: p.hash }),
      ).toEqual({ ok: true });
      await s.in(async (tx) => {
        await tx.insert(executions).values({
          workspaceId: s.workspaceId,
          id: `exe_${crypto.randomUUID()}`,
          proposalId,
          state: "pending",
          sentAt,
        });
        await setStopped(tx, s.admin, true);
      });
    });
    return { s, end: await caseFlow(s.workspaceId, s.caseId) };
  }

  test("what was claimed and not sent is theirs, and surely did not go out", async () => {
    const { s, end } = await heldRun(null);
    expect(end).toBe("taken_over");
    expect(await s.look()).toMatchObject({
      state: "taken_over",
      executions: ["refused"],
      asked: 0,
    });
  });

  test("what was sent is in doubt", async () => {
    const { s, end } = await heldRun(new Date());
    expect(end).toBe("in_doubt");
    expect(await s.look()).toMatchObject({
      state: "in_doubt",
      executions: ["in_doubt"],
      asked: 0,
    });
  });
});

test("no connection to the database waits for Shopify: six refunds hang, and another shop's page answers", async () => {
  const other = await store();
  // At each question that is asked on the way. The pool lends five connections.
  for (const name of ["Payment", "Refund", "Acted"]) {
    const all = await Promise.all(
      Array.from({ length: 6 }, async () => {
        const s = await store();
        return { s, asked: await s.approved() };
      }),
    );
    for (const { s } of all) s.it.held = [name];
    const sent = Promise.all(all.map(({ s, asked }) => s.send(asked)));
    await until(() => {
      for (const { s } of all) expect(s.it.calls).toContain(name);
    });
    const began = Date.now();
    await other.look();
    expect(Date.now() - began, name).toBeLessThan(2_000);
    for (const { s } of all) s.it.held = [];
    expect(new Set(await sent), name).toEqual(new Set(["done"]));
  }
}, 60_000);

describe("which case a refund belongs to", () => {
  const actions = (s: Store) =>
    s.in((tx) =>
      tx
        .select({
          id: shopActions.id,
          cents: shopActions.amountCents,
          caseId: shopActions.caseId,
          executionId: shopActions.executionId,
        })
        .from(shopActions)
        .orderBy(shopActions.id),
    );
  /** An execution that may have gone out, and that nobody looked for yet. */
  async function sent(p?: Proposal) {
    const s = await store();
    const asked = await s.approved(p);
    s.it.on.Refund = ["unheard"];
    await s.later(asked);
    return { s, id: (await s.row(asked.proposalId)).id };
  }
  const free = { caseId: null, executionId: null };

  test("two refunds with one note: both are written, and the first is ours", async () => {
    const { s, id } = await sent();
    byStaff(s.order, "23.33", noteOf(id));
    byStaff(s.order, "23.33", noteOf(id));
    s.order.refunds[1].processedAt = "2026-12-11T09:00:00Z";
    await s.copy();
    const mine = { caseId: s.caseId, executionId: id };
    expect(await actions(s)).toEqual([
      { id: "900", cents: 2333, ...free },
      { id: "901", cents: 2333, ...mine },
    ]);
    // One that comes later, when ours is there already, is written too.
    byStaff(s.order, "23.33", noteOf(id));
    await s.copy();
    await s.copy();
    expect(await actions(s)).toEqual([
      { id: "900", cents: 2333, ...free },
      { id: "901", cents: 2333, ...mine },
      { id: "902", cents: 2333, ...free },
    ]);
  });

  test.each<[string, (s: Store, id: string) => unknown]>([
    ["another amount", (s, id) => byStaff(s.order, "23.34", noteOf(id))],
    [
      "words around it",
      (s, id) => byStaff(s.order, "23.33", `See ${noteOf(id)}`),
    ],
    [
      "an execution that does not exist",
      (s) => byStaff(s.order, "23.33", noteOf(`exe_${crypto.randomUUID()}`)),
    ],
    [
      "an execution of another shop",
      async (s) => byStaff(s.order, "23.33", noteOf((await sent()).id)),
    ],
    [
      "an execution on another order",
      (s, id) => {
        const other = orderAtShopify(1008);
        byStaff(other, "23.33", noteOf(id));
        s.it.orders.push(other);
      },
    ],
    [
      "an execution that is no refund",
      async (s, id) => {
        await owner.query(
          `update proposals p set action = 'store_credit' from executions e
           where e.id = $1 and p.id = e.proposal_id`,
          [id],
        );
        byStaff(s.order, "23.33", noteOf(id));
      },
    ],
  ])("one that names %s is written down without a case", async (_, happens) => {
    const { s, id } = await sent();
    await happens(s, id);
    await s.copy();
    expect(await actions(s)).toEqual([
      { id: "900", cents: expect.any(Number), ...free },
    ]);
  });

  test("one that turns up when the case's words are gone is tied to it, and the copy works", async () => {
    const { s, id } = await sent();
    const other = await s.ticket();
    await owner.query(
      "update cases set state = 'taken_over', created_at = now() - interval '91 days' where id = $1",
      [s.caseId],
    );
    for (const table of ["case_events", "asks", "decisions", "executions"])
      await owner.query(
        `update ${table} set created_at = now() - interval '91 days'
         ${table === "executions" ? ", updated_at = now() - interval '91 days'" : ""}
         where workspace_id = $1`,
        [s.workspaceId],
      );
    await copyFor(s.workspaceId, other);
    const { rows } = await s.in((tx) =>
      tx.execute(sql`select blank_case(${s.caseId}) as done`),
    );
    expect(rows).toEqual([{ done: true }]);
    byStaff(s.order, "23.33", noteOf(id));
    expect(await copyFor(s.workspaceId, other)).toBe("copied");
    expect(await actions(s)).toEqual([
      { id: "900", cents: 2333, caseId: s.caseId, executionId: id },
    ]);
  });

  test("a copy that finds it waits for whoever holds the case, and locks no order before that", async () => {
    const { s, id } = await sent();
    byStaff(s.order, "23.33", noteOf(id));
    const other = await s.ticket();
    let copying: Promise<unknown> = Promise.resolve();
    // As the executor: the case first, and its order a moment later.
    await s.in(async (tx) => {
      await tx.execute(
        sql`select from cases where id = ${s.caseId} for update`,
      );
      s.it.calls = [];
      copying = copyFor(s.workspaceId, other);
      await vi.waitFor(
        async () => {
          const { rows } = await owner.query(
            `select 1 from pg_locks l join pg_stat_activity a using (pid)
             where not l.granted and a.datname = current_database()
               and a.query ilike '%cases%'`,
          );
          expect(rows.length).toBeGreaterThan(0);
        },
        { timeout: 10_000, interval: 50 },
      );
      await tx.execute(sql`select from shop_orders for update nowait`);
    });
    expect(await copying).toBe("copied");
    expect((await actions(s))[0]).toMatchObject({ executionId: id });
  });
});

describe("the pieces", () => {
  const id = "exe_0a1b2c3d-0000-4000-8000-0123456789ab";

  test("a note names an execution only as a whole", () => {
    expect(noteOf(id)).toBe(`Shepley ${id}`);
    expect(executionIn(noteOf(id))).toBe(id);
    for (const note of [
      null,
      "",
      id,
      `Shepley ${id} `,
      `Shepley ${id}\n`,
      `shepley ${id}`,
      `x Shepley ${id}`,
      "Shepley exe_1",
    ])
      expect(executionIn(note), `${note}`).toBeNull();
  });

  test("an amount is written in whole cents", () => {
    for (const [cents, text] of [
      [1, "0.01"],
      [10, "0.10"],
      [2333, "23.33"],
      [100_000_010, "1000000.10"],
    ] as const)
      expect(amountOf(cents)).toBe(text);
  });

  /** Answers with this order, whatever is asked. */
  const asks = (order: unknown): Ask =>
    (async (_, __, shape) => shape.parse({ order })) as Ask;
  const lines = [{ lineId: "100702", quantity: 1 }];
  const mine = (
    text = "23.33",
    payments = ["SUCCESS"],
    of = lines,
    note: string | null = noteOf(id),
  ) => refundAtShopify(900, text, payments, of, note);
  const seen = (order: unknown) =>
    look(asks(order), "100700", id, { lines, amountCents: 2333 });

  test.each<[string, string, unknown[]]>([
    ["none", "nothing", []],
    [
      "one without a note",
      "nothing",
      [mine("23.33", ["SUCCESS"], lines, null)],
    ],
    ["one that fits", "done", [mine()]],
    ["the same amount with a zero more", "done", [mine("23.330")]],
    ["one whose payment is pending", "under_way", [mine("23.33", ["PENDING"])]],
    [
      "one whose payment waits for an answer",
      "under_way",
      [mine("23.33", ["AWAITING_RESPONSE"])],
    ],
    ["one whose payment is unknown", "under_way", [mine("23.33", ["UNKNOWN"])]],
    ["one without any payment", "under_way", [mine("0.0", [])]],
    ["one that failed", "other", [mine("23.33", ["FAILURE"])]],
    ["one cent more", "other", [mine("23.34")]],
    [
      "the amount in two payments",
      "other",
      [mine("23.33", ["SUCCESS", "SUCCESS"])],
    ],
    ["a pending one of another amount", "other", [mine("2.33", ["PENDING"])]],
    ["no items", "other", [mine("23.33", ["SUCCESS"], [])]],
    [
      "more items",
      "other",
      [
        mine(
          "23.33",
          ["SUCCESS"],
          [...lines, { lineId: "100701", quantity: 1 }],
        ),
      ],
    ],
    [
      "two of the item",
      "other",
      [mine("23.33", ["SUCCESS"], [{ lineId: "100702", quantity: 2 }])],
    ],
    ["one that fits beside one that does not", "done", [mine("1.0"), mine()]],
    [
      "as many as an answer holds, and not ours",
      "other",
      Array.from({ length: 10 }, () => mine("1.0", ["SUCCESS"], [], null)),
    ],
  ])("%s: %s", async (_, state, refunds) => {
    expect(await seen({ refunds })).toBe(state);
  });

  test("a refund whose own total differs from its payments is not done", async () => {
    const odd = { ...mine(), totalRefundedSet: amount("20.00") };
    expect(await seen({ refunds: [odd] })).toBe("other");
  });

  test("an order that Shopify shows no more says nothing", async () => {
    expect(await seen(null)).toBe("other");
    expect(await paymentOf(asks(null), "100700")).toBeNull();
  });
});
