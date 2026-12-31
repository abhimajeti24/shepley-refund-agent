import { eq } from "drizzle-orm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { RetryableError } from "workflow";
import { type Choice, changedSince, openAsk } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import { asks, cases, executions } from "@/db/schema";
import { beforeSending } from "@/flows/before-crew";
import { caseFlow } from "@/flows/case";
import type { Proposal } from "@/shop/actions";
import { warnings } from "@/shop/by-hand";
import { noteOf } from "@/shopify/act";
import { copyFor } from "@/shopify/copy";
import { cancelAtShopify, giveBack } from "../e2e/shopify-stand-in";
import { crew } from "./helpers/crew";
import type { Order, Store } from "./helpers/in-store";
import { orderAtShopify } from "./helpers/shopify";

// Two cases of one order of a store. What one of them sent can be unknown to our
// copy, so nothing else that moves money goes out until it is settled.

const {
  answers,
  cancelIt,
  packing,
  refundHat,
  reply,
  step,
  stops,
  store,
  until,
} = await vi.hoisted(() => import("./helpers/in-store"));
afterEach(() => {
  answers.length = 0;
});

const refundTent: Proposal = {
  ...refundHat,
  lines: [{ lineId: "100701", quantity: 1 }],
  amountCents: 9720,
};
const credit: Proposal = {
  ...refundHat,
  action: "store_credit",
  lines: [],
  amountCents: 500,
};
const OPEN = (noun: string) =>
  `A ${noun} for another case of this order was started, and it isn't clear yet whether it went out. Until it is, Shepley sends no other refund or cancellation on this order.`;
const DENIED = (noun: string) =>
  `A ${noun} for another case of this order was started, and a person said that it didn't go out. It can still turn up, so look at order 1007 in Shopify first.`;
const LAST =
  "Something for another case of this order may have gone out, so nothing was sent for this one.";

type Asked = Awaited<ReturnType<Store["ask"]>> & { about: string };
/** A store with two tickets about its one order. */
async function two(order?: Order) {
  const s = await store(order);
  const other = await s.ticket();
  await copyFor(s.workspaceId, other);
  const asked = async (p: Proposal, about: string): Promise<Asked> => ({
    ...(await s.ask(p, about)),
    about,
  });
  /** Its step: a fresh copy, and then the executor. */
  const go = async ({ id, proposalId }: Asked, lastTry = false) =>
    (await beforeSending(s.workspaceId, proposalId, id, lastTry)) ??
    s.send({ id, proposalId }, lastTry);
  /** The same where it has to come again, with nothing stored as sent. */
  const waits = async (one: Asked) => {
    const e = await go(one).then(
      (outcome) => outcome,
      (e) => e,
    );
    expect(e).toBeInstanceOf(RetryableError);
    expect(await s.row(one.proposalId)).toMatchObject({
      state: "pending",
      sentAt: null,
    });
  };
  return {
    ...s,
    go,
    waits,
    first: (p: Proposal = refundHat) => asked(p, s.caseId),
    second: (p: Proposal = refundHat) => asked(p, other),
    approve: ({ id, hash }: Asked) =>
      s.answer(id, { choice: "approve", proposalHash: hash }),
    /** The run asks what became of it, and a person says so. */
    says: async (one: Asked, choice: "went_out" | "take_over") => {
      const { id } = await s.in((tx) =>
        openAsk(tx, {
          caseId: one.about,
          proposalId: one.proposalId,
          rule: "in_doubt",
          question: "Did it?",
          found: [],
          wouldDo: "",
        }),
      );
      expect(await s.answer(id, { choice })).toEqual({ ok: true });
    },
    /** What is told as changed on the order since it was asked. */
    changes: async ({ id, about }: Asked) =>
      s.in(async (tx) => {
        const [ask] = await tx.select().from(asks).where(eq(asks.id, id));
        return changedSince(tx, about, ask.facts, 1007);
      }),
    detail: async ({ id }: Asked) => {
      const found = await s.in((tx) => askDetail(tx, id, true));
      if (!found) throw new Error("no such ask");
      return found;
    },
    /** All that it was asked to do. */
    requests: () => s.it.refunds.length + s.it.cancels.length,
  };
}
type Two = Awaited<ReturnType<typeof two>>;

/** The first is sent, and nobody ever hears of it: its row is in doubt. */
async function doubted(s: Two, p: Proposal = refundHat) {
  const one = await s.first(p);
  await s.yes(one);
  s.it.on = { Refund: ["unheard"], Cancel: ["unheard"] };
  expect(await s.go(one, true)).toBe("in_doubt");
  expect((await s.row(one.proposalId)).sentAt).not.toBeNull();
  return one;
}

describe("two refunds of two cases for one harm", () => {
  /** Both steps at once, then whoever was held once more. One refund, always. */
  async function race(s: Two, both: Asked[]) {
    const ends = await Promise.allSettled(both.map((one) => s.go(one)));
    const done = ends.findIndex(
      (e) => e.status === "fulfilled" && e.value === "done",
    );
    expect(done).toBeGreaterThanOrEqual(0);
    const held = ends[1 - done];
    if (held.status === "rejected")
      expect(held.reason).toBeInstanceOf(RetryableError);
    else expect(held.value).toBe("changed");
    expect(await s.go(both[1 - done])).toBe("changed");
    expect(s.order.refunds).toHaveLength(1);
    expect(s.it.refunds).toHaveLength(1);
  }
  const rounds = [1, 2, 3, 4, 5, 6];

  test.each(
    rounds,
  )("both approved while an admin has stopped all runs, then resumed: one refund (%i)", async () => {
    const s = await two();
    const both = [await s.first(), await s.second()];
    await stops[1][2](s, true);
    for (const one of both) {
      await s.yes(one);
      expect(await s.go(one)).toBe("paused");
    }
    await stops[1][2](s, false);
    await race(s, both);
  });

  test.each(rounds)("both at the same moment: one refund (%i)", async () => {
    const s = await two();
    const both = [await s.first(), await s.second()];
    for (const one of both) await s.yes(one);
    await race(s, both);
  });

  test("the first request is slow: the second waits, and then sees what the first did", async () => {
    const s = await two();
    const [one, other] = [await s.first(), await s.second()];
    await s.yes(one);
    await s.yes(other);
    s.it.held = ["Refund"];
    const sending = s.go(one);
    await until(() => expect(s.it.calls).toContain("Refund"));
    await s.waits(other);
    await s.waits(other);
    s.it.held = [];
    expect(await sending).toBe("done");
    s.it.calls = [];
    expect(await s.go(other)).toBe("changed");
    expect(s.it.calls).toContain("OneOrder");
    expect(s.order.refunds).toHaveLength(1);
  });

  test("both have asked Shopify for the payment before either is sent: one refund", async () => {
    const s = await two();
    const both = [await s.first(), await s.second()];
    for (const one of both) await s.yes(one);
    s.it.held = ["Payment"];
    const racing = race(s, both);
    await until(() =>
      expect(s.it.calls.filter((c) => c === "Payment")).toHaveLength(2),
    );
    s.it.held = [];
    await racing;
  });

  test("the first is sent again after nobody heard of it, while the second waits: one refund", async () => {
    const s = await two();
    const [one, other] = [await s.first(), await s.second()];
    await s.yes(one);
    await s.yes(other);
    s.it.on.Refund = ["unheard"];
    await s.later(one);
    await s.waits(other);
    await s.age(one, 31);
    expect(await s.go(one)).toBe("done");
    expect(await s.go(other)).toBe("changed");
    expect(s.order.refunds).toHaveLength(1);
  });

  test("the first is done, and Shopify's list of the order does not show it yet: a change all the same", async () => {
    const s = await two();
    const [one, other] = [await s.first(), await s.second()];
    await s.yes(one);
    await s.yes(other);
    const before = structuredClone(s.order);
    s.it.on.Sender = ["yes", 503];
    expect(await s.go(one)).toBe("done");
    // Every copy from here on is of the order as it was.
    s.it.orders = [before];
    expect(await s.go(other)).toBe("changed");
    expect((await s.look()).refundedInCopy).toBe(0);
    expect(await s.changes(other)).toEqual([
      "1 more of Wool hat was refunded or replaced.",
    ]);
    expect(s.it.refunds).toHaveLength(1);
  });
});

describe("a first one in doubt", () => {
  test("is never answered: the second waits, and on its last try a person is asked", async () => {
    const s = await two();
    const other = await s.second();
    await s.yes(other);
    await doubted(s);
    await s.waits(other);
    expect(await s.go(other, true)).toEqual({ refused: LAST });
    // So it can be approved again once the first is settled.
    expect(await s.row(other.proposalId)).toMatchObject({
      state: "refused",
      sentAt: null,
    });
    expect(s.requests()).toBe(0);
    expect(s.order.refunds).toHaveLength(0);
  });

  test("went out, a person says: the second sees a change", async () => {
    const s = await two();
    const other = await s.second();
    await s.yes(other);
    await s.says(await doubted(s), "went_out");
    expect(await s.go(other)).toBe("changed");
    expect(s.requests()).toBe(0);
  });

  test("didn't, a person says: it holds nobody up", async () => {
    const s = await two();
    const other = await s.second();
    await s.yes(other);
    await s.says(await doubted(s), "take_over");
    expect(await s.go(other)).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
  });

  test("Shopify said no to the first: it holds nobody up", async () => {
    const s = await two();
    const [one, other] = [await s.first(), await s.second()];
    await s.yes(one);
    s.it.on.Refund = ["refused"];
    expect(await s.go(one)).toMatchObject({ refused: expect.any(String) });
    await s.yes(other);
    expect(await s.go(other)).toBe("done");
  });
});

describe("a cancellation beside a refund", () => {
  test.each([
    ["a refund waits for a cancellation", cancelIt, refundHat],
    ["a cancellation waits for a refund", refundHat, cancelIt],
    ["a cancellation waits for a cancellation", cancelIt, cancelIt],
  ])("%s, and then sees the change", async (_, p, q) => {
    const s = await two(packing());
    const [one, other] = [await s.first(p), await s.second(q)];
    await s.yes(one);
    await s.yes(other);
    s.it.held = ["Refund", "Job"];
    const sending = s.go(one).catch((e) => e);
    await until(() => expect(s.requests()).toBe(1));
    await s.waits(other);
    s.it.held = [];
    // Its job can begin after the last look.
    if ((await sending) !== "done") expect(await s.go(one)).toBe("done");
    expect(await s.go(other)).toBe("changed");
    expect(s.requests()).toBe(1);
  });

  test("the order was cancelled for the first, and Shopify's list does not show it yet: a change all the same", async () => {
    const s = await two(packing());
    const [one, other] = [await s.first(cancelIt), await s.second()];
    await s.yes(one);
    await s.yes(other);
    const before = structuredClone(s.order);
    s.it.on.Sender = ["yes", 503];
    expect(await s.go(one)).toBe("done");
    s.it.orders = [before];
    expect(await s.go(other)).toBe("changed");
    expect(await s.changes(other)).toEqual([
      "The order went from processing to cancelled.",
    ]);
    expect(s.requests()).toBe(1);
  });
});

test("two items of one order, both rightful: the second is asked about again, and then goes out", async () => {
  const s = await two();
  const [one, other] = [await s.first(), await s.second(refundTent)];
  await s.yes(one);
  await s.yes(other);
  expect(await s.go(one)).toBe("done");
  expect(await s.go(other)).toBe("changed");
  const again = await s.second(refundTent);
  await s.yes(again);
  expect(await s.go(again)).toBe("done");
  expect(s.order.refunds).toHaveLength(2);
});

test("an order of the same number in another workspace holds nothing up", async () => {
  const s = await two();
  await doubted(s);
  const t = await two();
  const asked = await t.first();
  await t.yes(asked);
  expect(await t.go(asked)).toBe("done");
});

test("nor does another order of the same customer", async () => {
  const s = await two();
  const next = orderAtShopify(1008);
  s.it.orders.push(next);
  await doubted(s);
  await s.copy();
  const asked = await s.second({
    ...refundHat,
    orderNumber: 1008,
    lines: [{ lineId: "100802", quantity: 1 }],
  });
  await s.yes(asked);
  expect(await s.go(asked)).toBe("done");
  expect(next.refunds).toHaveLength(1);
});

test("replies are not held, beside each other or beside a refund in doubt", async () => {
  const s = await two();
  await doubted(s);
  const other = await s.second(reply);
  await s.yes(other);
  expect(await s.go(other)).toBe("done");

  const t = await two();
  const both = [await t.first(reply), await t.second(reply)];
  for (const one of both) await t.yes(one);
  expect(await Promise.all(both.map((one) => t.go(one)))).toEqual([
    "done",
    "done",
  ]);
});
