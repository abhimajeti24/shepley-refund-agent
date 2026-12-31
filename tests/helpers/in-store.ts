import { inspect } from "node:util";
import { eq } from "drizzle-orm";
import { afterAll, afterEach, beforeEach, expect, vi } from "vitest";
import { RetryableError } from "workflow";
import { openCase } from "@/agent/cases";
import { type Choice, openAsk } from "@/asks/asks";
import { withWorkspace } from "@/db/client";
import {
  cases,
  decisions,
  executions,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { answerAsk } from "@/flows/start";
import { atVolume } from "@/gate/gate";
import { currentLimits } from "@/gate/limits";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { setStopped } from "@/shop/stop";
import type { Currency } from "@/shop/store";
import type { Ask } from "@/shopify/calls";
import { copyFor } from "@/shopify/copy";
import { amountOf } from "@/shopify/order";
import { refundAtShopify, WORDS } from "../../e2e/shopify-stand-in";
import { owner } from "./db";
import { amount, orderAtShopify } from "./shopify";

// For the tests of what a store does with what a person approved. Import this in
// `vi.hoisted`, so that its mocks are there before the app is.

const shopify = await vi.hoisted(async () =>
  (await import("./shopify")).startShopify(),
);
export { shopify };
// Without the workflow plugin a run and its steps are plain functions. Whoever
// is asked answers with the next of these, and a held run is resumed at once.
export const answers: ((askId: string) => Promise<unknown>)[] = [];
/** What every run waited for, by the names of its hooks. */
export const hooks: string[] = [];
/** Which try every step is at. The fourth is the last one. */
export const step = { attempt: 1 };
vi.mock("workflow", async (real) => ({
  ...(await real<typeof import("workflow")>()),
  sleep: async () => {},
  getStepMetadata: () => step,
  createHook: ({ token }: { token: string }) => {
    hooks.push(token);
    return {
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
    };
  },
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
  step.attempt = 1;
  vi.restoreAllMocks();
  const text = inspect(printed, { depth: 9 });
  for (const secret of [WORDS, "mara", "Mara", "shpat_", "tent", "4242"])
    expect(text.includes(secret), `prints ${secret}`).toBe(false);
});
afterAll(() => shopify.close());

export type Order = ReturnType<typeof orderAtShopify>;
export const refundHat: Proposal = {
  action: "refund",
  orderNumber: 1007,
  lines: [{ lineId: "100702", quantity: 1 }],
  amountCents: 2333,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
/** All of an order that was not sent yet, so nothing is left to give back. */
export const refundAll: Proposal = {
  ...refundHat,
  lines: [
    { lineId: "100702", quantity: 2 },
    { lineId: "100701", quantity: 1 },
  ],
  amountCents: 14886,
};
export const cancelIt: Proposal = {
  action: "cancel_order",
  orderNumber: 1007,
  lines: [],
  amountCents: 14886,
  clauses: ["6.1"],
  reply: "Your order is cancelled, and your money is on its way back.",
};
export const reply: Proposal = {
  action: "reply_only",
  orderNumber: 1007,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "We are looking into it.",
};

/** A connected store with this order, and a ticket of who placed it. */
export async function store(
  order: Order = orderAtShopify(),
  currency?: Currency,
) {
  const shop = await shopify.ready(currency);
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
  const askAgain = ({ proposalId, hash }: Asked, about = caseId) =>
    within(async (tx) => {
      const { id } = await openAsk(tx, {
        caseId: about,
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
    /** A yes that `decide` would not take, as if it had got past it. */
    slipped: async (p: Proposal, about = caseId) => {
      const asked = await ask(p, about);
      await within((tx) =>
        tx.insert(decisions).values({
          workspaceId,
          askId: asked.id,
          choice: "approve",
          proposalId: asked.proposalId,
          proposalHash: asked.hash,
          userId: admin.userId,
        }),
      );
      return asked;
    },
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
export type Store = Awaited<ReturnType<typeof store>>;

/** Staff give this much back in Shopify, for one hat. */
export function byStaff(
  order: Order,
  text: string,
  note: string | null = null,
) {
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
export function soon() {
  const real = AbortSignal.timeout.bind(AbortSignal);
  vi.spyOn(AbortSignal, "timeout").mockImplementation((ms) =>
    real(ms === 8_000 ? 400 : ms),
  );
}
export const until = (check: () => void) =>
  vi.waitFor(check, { timeout: 10_000, interval: 10 });
/** What every refund that went out once looks like. */
export const wentOut = (executionId: string, caseId: string) => ({
  state: "closed",
  reply: refundHat.reply,
  refundedInCopy: 2333,
  actions: [{ cents: 2333, caseId, executionId }],
  executions: ["done"],
  refunds: 1,
});

/** Paid, and still being packed. */
export function packing(number?: number): Order {
  const order = orderAtShopify(number);
  order.fulfillments = [];
  for (const line of order.lineItems.nodes)
    line.unfulfilledQuantity = line.quantity;
  return order;
}
/** Whether one more action would be past this many, or this much for a day. */
export const pastVolume = (
  s: Store,
  customerActions90d: number,
  workspaceDailyCents: number,
) =>
  s.in(async (tx) => {
    const limits = await currentLimits(tx);
    const volume = { customerActions90d, workspaceDailyCents };
    const [c] = await tx.select().from(cases).where(eq(cases.id, s.caseId));
    // Two hours ago. The tests give a refund an age of up to an hour, and in the
    // first hour after midnight in UTC that would be of the day before.
    const now = new Date(Date.now() - 7_200_000);
    return atVolume(tx, { ...limits, volume }, c.customerId, now, "USD");
  });

/** That what was done so far counts as so many actions with so much money. */
export async function counts(s: Store, actions: number, cents: number) {
  const past = (money: string) => ({ why: expect.stringContaining(money) });
  expect(await pastVolume(s, actions + 1, cents + 1)).toBeNull();
  expect(await pastVolume(s, actions, cents + 1)).toMatchObject(
    past(`already had ${actions} money action`),
  );
  expect(await pastVolume(s, actions + 1, cents)).toMatchObject(
    past(`$${amountOf(cents)} has already gone out today`),
  );
}

export const stops: [
  string,
  string,
  (s: Store, on: boolean) => Promise<unknown>,
][] = [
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

/** Answers with this order, whatever is asked. */
export const showing = (order: unknown): Ask =>
  (async (_, __, shape) => shape.parse({ order })) as Ask;
