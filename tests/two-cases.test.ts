import { eq, sql } from "drizzle-orm";
import { createElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, test, vi } from "vitest";
import { RetryableError } from "workflow";
import { Desk } from "@/app/(app)/asks/keys";
import { AskView } from "@/app/(app)/asks/screen";
import { whatIsLeft } from "@/app/(app)/cases/[id]/blanked";
import { story } from "@/app/(app)/cases/[id]/story";
import { type Choice, changedSince, openAsk } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import { asks, cases, executions, shopActions, shopOrders } from "@/db/schema";
import { beforeSending } from "@/flows/before-crew";
import { caseFlow } from "@/flows/case";
import { tools } from "@/mcp/tools";
import type { Proposal } from "@/shop/actions";
import { warnings } from "@/shop/by-hand";
import { noteOf } from "@/shopify/act";
import { copyFor } from "@/shopify/copy";
import { cancelAtShopify, giveBack } from "../e2e/shopify-stand-in";
import { crew } from "./helpers/crew";
import { owner } from "./helpers/db";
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
vi.mock("next/navigation", async (real) => ({
  ...(await real<object>()),
  useRouter: () => ({}),
}));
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
const GONE = (noun: string) =>
  `A ${noun} for another case of this order was started, and nobody could confirm whether it went out. That case can't be answered any more, so look at order 1007 in Shopify first.`;
const UNREAD =
  "Something for another case of this order can still turn up, and that wasn't known when this was approved. So nothing was sent for this one.";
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
  /** Puts the question whether it went out. */
  const didIt = async (one: Asked) => {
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
    return id;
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
      const id = await didIt(one);
      expect(await s.answer(id, { choice })).toEqual({ ok: true });
    },
    didIt,
    /**
     * The app was removed, its case was given up and lost its words 48 hours
     * later, and then the store was connected again.
     */
    blank: async ({ about }: Asked) => {
      const store = [s.workspaceId];
      await owner.query(
        "update stores set removed_at = now() - interval '49 hours' where workspace_id = $1",
        store,
      );
      const { rows } = await s.in(async (tx) => {
        await tx
          .update(cases)
          .set({ state: "taken_over" })
          .where(eq(cases.id, about));
        return tx.execute(sql`select blank_case(${about}) as done`);
      });
      expect(rows).toEqual([{ done: true }]);
      await owner.query(
        "update stores set removed_at = null where workspace_id = $1",
        store,
      );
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

  test("didn't, a person says after the second was approved: that is asked about again, once", async () => {
    const s = await two();
    const other = await s.second();
    await s.yes(other);
    await s.says(await doubted(s), "take_over");
    expect(await s.go(other)).toEqual({ refused: UNREAD });
    expect(await s.row(other.proposalId)).toMatchObject({
      state: "refused",
      sentAt: null,
    });
    expect(s.requests()).toBe(0);
    // The same draft, now that its question warns.
    const again = await s.askAgain(other, other.about);
    await s.yes(again);
    expect(await s.go({ ...again, about: other.about })).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
  });

  test("didn't, a person says before the second is approved: that yes counts", async () => {
    const s = await two();
    const other = await s.second();
    await s.says(await doubted(s), "take_over");
    await s.yes(other);
    expect(await s.go(other)).toBe("done");
  });

  test("didn't, of a cancellation, and the second is one too: asked about again before Shopify is", async () => {
    const s = await two(packing());
    const other = await s.second(cancelIt);
    await s.yes(other);
    await s.says(await doubted(s, cancelIt), "take_over");
    s.it.calls = [];
    expect(await s.send(other)).toEqual({ refused: UNREAD });
    expect(s.it.calls).toEqual([]);
  });

  test("each other case can say so once, so a yes is asked for again at most once for each", async () => {
    const s = await two();
    const about = await s.ticket();
    await copyFor(s.workspaceId, about);
    for (const earlier of [await s.first(), await s.second()]) {
      const asked = { ...(await s.ask(refundHat, about)), about };
      await s.yes(asked);
      await s.yes(earlier);
      s.it.on.Refund = ["unheard"];
      expect(await s.go(earlier, true)).toBe("in_doubt");
      await s.says(earlier, "take_over");
      expect(await s.go(asked)).toEqual({ refused: UNREAD });
    }
    const asked = { ...(await s.ask(refundHat, about)), about };
    await s.yes(asked);
    expect(await s.go(asked)).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
  });

  test.each([
    ["before", -1, { refused: UNREAD }],
    ["after", 1, "done"],
  ])("a yes a millionth of a second %s that word is told apart from it", async (_, micros, outcome) => {
    const s = await two();
    const other = await s.second();
    const one = await doubted(s);
    await s.says(one, "take_over");
    await s.yes(other);
    const { rowCount } = await owner.query(
      `update decisions set created_at = d.created_at + make_interval(secs => $3 / 1000000.0)
       from decisions d join asks a on a.workspace_id = d.workspace_id and a.id = d.ask_id
       where d.workspace_id = $1 and d.choice = 'take_over' and a.case_id = $4
         and decisions.workspace_id = $1 and decisions.ask_id = $2`,
      [s.workspaceId, other.id, micros, one.about],
    );
    expect(rowCount).toBe(1);
    expect(await s.go(other)).toEqual(outcome);
  });

  test("Shopify said no to the first: it holds nobody up, and nobody is warned", async () => {
    const s = await two();
    const [one, other] = [await s.first(), await s.second()];
    await s.yes(one);
    s.it.on.Refund = ["refused"];
    expect(await s.go(one)).toMatchObject({ refused: expect.any(String) });
    expect((await s.detail(other)).order?.elsewhere).toEqual([]);
    await s.yes(other);
    expect(await s.go(other)).toBe("done");
  });
});

describe("a first one that nobody can settle any more", () => {
  const how = async (s: Two, state: string, p: Proposal) => {
    if (state === "in_doubt") return doubted(s, p);
    const one = await s.first(p);
    await s.yes(one);
    s.it.on = { Refund: ["unheard"], Cancel: ["unheard"] };
    await s.later(one);
    return one;
  };
  test.each<[string, string, Proposal, () => Order]>([
    ["in_doubt", "refund", refundHat, orderAtShopify],
    ["pending", "refund", refundHat, orderAtShopify],
    ["in_doubt", "cancellation", cancelIt, packing],
  ])("%s, a %s, and the words of its case are deleted: it warns, and holds nobody up", async (state, noun, p, order) => {
    const s = await two(order());
    const one = await how(s, state, p);
    const question = await s.didIt(one);
    const other = await s.second(p);
    expect((await s.detail(other)).order?.elsewhere).toEqual([OPEN(noun)]);
    await s.blank(one);
    expect((await s.row(one.proposalId)).state).toBe(state);
    expect(await s.answer(question, { choice: "take_over" })).toMatchObject({
      ok: false,
    });
    const { order: shown, currency } = await s.detail(other);
    expect(shown?.elsewhere).toEqual([GONE(noun)]);
    if (!shown) throw new Error("no order");
    expect(warnings(credit, shown, currency)).toContain(GONE(noun));
    await s.yes(other);
    s.it.on = {};
    expect(await s.go(other)).toBe("done");
    expect(s.requests()).toBe(1);
  });

  test("it was approved before those words were deleted: a person is asked again", async () => {
    const s = await two();
    const other = await s.second();
    await s.yes(other);
    await s.blank(await doubted(s));
    expect(await s.go(other)).toEqual({ refused: UNREAD });
    const again = await s.second();
    await s.yes(again);
    expect(await s.go(again)).toBe("done");
  });

  test("what is left of its run sends nothing again", async () => {
    const s = await two();
    const one = await how(s, "pending", refundHat);
    await s.blank(one);
    await s.age(one, 31);
    s.it.calls = [];
    await s.later(one);
    expect(s.it.calls).not.toContain("Refund");
    expect(await s.send(one, true)).toBe("in_doubt");
    expect(s.it.calls).not.toContain("Refund");
  });

  test("a copy finds it later: nobody says any more that it can turn up", async () => {
    const s = await two();
    const one = await doubted(s);
    const other = await s.second();
    await s.blank(one);
    const { id } = await s.row(one.proposalId);
    giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, noteOf(id));
    await copyFor(s.workspaceId, other.about);
    const { order, changes } = await s.detail(other);
    expect(order?.elsewhere).toEqual([]);
    expect(changes).toContain("$23.33 more was refunded.");
    expect(changes).toContain("1 more of Wool hat was refunded or replaced.");
  });
});

describe("a first one in doubt that a copy has found", () => {
  test("the second sees a change and can go on, and the first still waits for its answer", async () => {
    const s = await two();
    const other = await s.second(refundTent);
    await s.yes(other);
    const one = await doubted(s);
    const question = await s.didIt(one);
    await s.waits(other);
    const { id } = await s.row(one.proposalId);
    giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, noteOf(id));
    expect(await s.go(other)).toBe("changed");
    expect(await s.changes(other)).toEqual([
      "$23.33 more was refunded.",
      "1 more of Wool hat was refunded or replaced.",
    ]);
    const again = await s.second(refundTent);
    expect((await s.detail(again)).order?.elsewhere).toEqual([]);
    await s.yes(again);
    expect(await s.go(again)).toBe("done");
    expect(s.order.refunds).toHaveLength(2);

    expect((await s.row(one.proposalId)).state).toBe("in_doubt");
    const asked = await s.in((tx) => askDetail(tx, question, true));
    expect(asked).toMatchObject({ open: true, shown: true });
    expect(await s.answer(question, { choice: "take_over" })).toMatchObject({
      why: "shown",
    });
    expect(await s.answer(question, { choice: "went_out" })).toEqual({
      ok: true,
    });
    // Counted once each.
    expect((await s.look()).actions.map((a) => a.cents).sort()).toEqual([
      2333, 9720,
    ]);
  });

  test("a refund of another amount that has our note is not it", async () => {
    const s = await two();
    const one = await doubted(s);
    const { id } = await s.row(one.proposalId);
    giveBack(s.order, 500, ["SUCCESS"], [], noteOf(id));
    await s.copy();
    const other = await s.second();
    expect((await s.detail(other)).order?.elsewhere).toEqual([OPEN("refund")]);
    expect(await s.approve(other)).toMatchObject({ why: "refused" });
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
  expect((await t.detail(asked)).order?.elsewhere).toEqual([]);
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
  expect((await s.detail(asked)).order?.elsewhere).toEqual([]);
  await s.yes(asked);
  expect(await s.go(asked)).toBe("done");
  expect(next.refunds).toHaveLength(1);
});

test("replies are not held, beside each other or beside a refund in doubt", async () => {
  const s = await two();
  await doubted(s);
  const other = await s.second(reply);
  expect((await s.detail(other)).order?.elsewhere).toEqual([OPEN("refund")]);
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

describe("where a person decides", () => {
  const byHand = (p: Proposal, hash: string): Choice => ({
    choice: "change",
    proposal: p,
    seenHash: hash,
  });

  test.each<[string, Proposal, Proposal, () => Order]>([
    ["refund", refundHat, refundHat, orderAtShopify],
    ["refund", refundHat, cancelIt, packing],
    ["cancellation", cancelIt, refundHat, packing],
  ])("a %s of another case is pending or in doubt: the page says so, and a yes is refused", async (noun, p, q, order) => {
    const s = await two(order());
    const one = await s.first(p);
    const other = await s.second(q);
    await s.yes(one);
    expect((await s.detail(other)).order?.elsewhere).toEqual([]);
    s.it.on = { Refund: ["unheard"], Cancel: ["unheard"] };
    await s.later(one);
    const no = {
      ok: false,
      why: "refused",
      problem: `${OPEN(noun)} So nothing was decided.`,
    };
    const told = async () => {
      const { order, orders } = await s.detail(other);
      expect(order?.elsewhere).toEqual([OPEN(noun)]);
      expect(orders).toEqual([]);
      expect(await s.approve(other)).toEqual(no);
      const more = { ...q, reply: "Other words." };
      expect(await s.answer(other.id, byHand(more, other.hash))).toEqual(no);
    };
    expect((await s.row(one.proposalId)).state).toBe("pending");
    await told();
    s.it.on = { Refund: ["unheard"], Cancel: ["unheard"] };
    expect(await s.send(one, true)).toBe("in_doubt");
    await told();
    // Nothing was stored, so it still waits for its answer.
    expect((await s.detail(other)).open).toBe(true);
  });

  test("the case itself is not another one", async () => {
    const s = await two();
    const one = await doubted(s);
    expect((await s.detail(one)).order?.elsewhere).toEqual([]);
  });

  test("what staff did by hand is told of it and never refused, and nor is a reply", async () => {
    const s = await two();
    const [a, b] = [await s.second(credit), await s.second(refundHat)];
    await doubted(s);
    const { order, currency } = await s.detail(a);
    if (!order) throw new Error("no order");
    expect(warnings(credit, order, currency)).toContain(OPEN("refund"));
    expect(await s.answer(b.id, byHand(credit, b.hash))).toEqual({ ok: true });

    const t = await two();
    const c = await t.second();
    await doubted(t);
    expect(await t.answer(c.id, byHand(reply, c.hash))).toEqual({ ok: true });
  });

  test("where they choose among the orders, each says it of itself", async () => {
    const s = await two();
    const { id } = await s.in((tx) =>
      openAsk(tx, {
        caseId: s.caseId,
        proposalId: null,
        rule: "model_unavailable",
        question: "Yours.",
        found: [],
        wouldDo: "",
      }),
    );
    const one = await s.second();
    await s.yes(one);
    s.it.on.Refund = ["unheard"];
    await s.later(one);
    const detail = await s.in((tx) => askDetail(tx, id, true));
    expect(detail?.orders.map((o) => [o.number, o.elsewhere])).toEqual([
      [1007, [OPEN("refund")]],
    ]);
    const facts = detail?.orders[0].facts;
    expect(
      await s.answer(id, {
        choice: "change",
        proposal: refundHat,
        seenHash: "",
        facts,
      }),
    ).toEqual({
      ok: false,
      why: "refused",
      problem: `${OPEN("refund")} So nothing was decided.`,
    });
  });

  test('after "It didn\'t" the page and the next question warn, and a yes counts', async () => {
    const s = await two();
    const other = await s.second();
    await s.says(await doubted(s), "take_over");
    expect((await s.detail(other)).order?.elsewhere).toEqual([
      DENIED("refund"),
    ]);
    expect(await s.approve(other)).toEqual({ ok: true });
  });

  test.each([
    ["open", OPEN("refund")],
    ["said not to have gone out", DENIED("refund")],
  ])("the page says it once, before the button, which is described by it: %s", async (how, line) => {
    const s = await two();
    const other = await s.second();
    const one = await doubted(s);
    if (how !== "open") await s.says(one, "take_over");
    // The question can have it too, and then says it to whoever cannot answer.
    const page = async (asked: Asked, role: "admin" | "viewer") => {
      const detail = await s.detail(asked);
      const view = await AskView({
        detail: { ...detail, ask: { ...detail.ask, found: [line] } },
        member: { ...s.admin, role },
        level: 1,
        next: null,
      });
      const desk = {} as { children: ReactNode };
      return renderToStaticMarkup(createElement(Desk, desk, view))
        .replaceAll("&#x27;", "'")
        .replaceAll("&quot;", '"');
    };
    const seen = await page(other, "admin");
    expect(seen.split(line)).toHaveLength(2);
    expect(seen.indexOf(line)).toBeLessThan(seen.indexOf("Approve refund of"));
    const [, id] = /id="([^"]+-first)"/.exec(seen) ?? [];
    expect(seen).toContain(`aria-describedby="${id} `);
    expect((await page(other, "viewer")).split(line)).toHaveLength(2);
    // Nothing of an order is in the way of a reply.
    const mail = await s.second(reply);
    expect(await page(mail, "admin")).not.toContain("Look at this first:");
  });

  test('a yes from before "It didn\'t" comes back as a question that warns', async () => {
    const s = await two();
    const third = await s.ticket();
    await s.in((tx) =>
      tx
        .update(cases)
        .set({ replay: { turns: crew(refundHat) } })
        .where(eq(cases.id, third)),
    );
    const put = Promise.withResolvers<string>();
    const go = Promise.withResolvers<void>();
    const yes = async (askId: string) => {
      const d = await s.in((tx) => askDetail(tx, askId));
      const proposalHash = d?.proposal?.hash ?? "";
      expect(
        await s.answer(askId, { choice: "approve", proposalHash }),
      ).toEqual({ ok: true });
    };
    answers.push(
      async (askId) => {
        await yes(askId);
        await s.says(await doubted(s), "take_over");
      },
      async (askId) => {
        put.resolve(askId);
        await go.promise;
      },
    );
    const run = caseFlow(s.workspaceId, third);
    const askId = await put.promise;
    const d = await s.in((tx) => askDetail(tx, askId));
    expect(d?.ask).toMatchObject({
      rule: "unable",
      found: [DENIED("refund"), UNREAD],
    });
    expect(s.requests()).toBe(0);
    await yes(askId);
    go.resolve();
    expect(await run).toBe("closed");
    expect(s.order.refunds).toHaveLength(1);
  });

  test.each([
    ['put after "It didn\'t"', DENIED("refund")],
    ["put after the words of the first case were deleted", GONE("refund")],
  ])("the question that is %s keeps the warning", async (_, line) => {
    const s = await two();
    const one = await doubted(s);
    if (line === GONE("refund")) await s.blank(one);
    else await s.says(one, "take_over");
    const third = await s.ticket();
    await s.in((tx) =>
      tx
        .update(cases)
        .set({ replay: { turns: crew(refundHat) } })
        .where(eq(cases.id, third)),
    );
    const put = Promise.withResolvers<string>();
    answers.push(async (askId) => {
      put.resolve(askId);
      await new Promise(() => {});
    });
    void caseFlow(s.workspaceId, third);
    const askId = await put.promise;
    const [ask] = await s.in((tx) =>
      tx.select().from(asks).where(eq(asks.id, askId)),
    );
    expect(ask.found.filter((f) => f === line)).toHaveLength(1);
  });

  test("the last try asks with the sentence, and a yes to that is refused until the first is settled", async () => {
    const s = await two();
    const one = await doubted(s);
    const third = await s.ticket();
    await s.in((tx) =>
      tx
        .update(cases)
        .set({ replay: { turns: crew(refundHat) } })
        .where(eq(cases.id, third)),
    );
    const put = Promise.withResolvers<string>();
    const settled = Promise.withResolvers<void>();
    let early: unknown;
    answers.push(
      async (askId) => {
        const d = await s.in((tx) => askDetail(tx, askId));
        const c: Choice = {
          choice: "approve",
          proposalHash: d?.proposal?.hash ?? "",
        };
        early = await s.answer(askId, c);
        // As if it had been said just before the first was sent.
        await s.in((tx) =>
          tx
            .update(executions)
            .set({ state: "refused" })
            .where(eq(executions.proposalId, one.proposalId)),
        );
        await s.answer(askId, c);
        await s.in((tx) =>
          tx
            .update(executions)
            .set({ state: "in_doubt" })
            .where(eq(executions.proposalId, one.proposalId)),
        );
        step.attempt = 4;
      },
      async (askId) => {
        put.resolve(askId);
        await settled.promise;
      },
    );
    const run = caseFlow(s.workspaceId, third);
    const askId = await put.promise;
    expect(early).toMatchObject({ why: "refused" });
    const d = await s.in((tx) => askDetail(tx, askId));
    expect(d?.ask).toMatchObject({ rule: "unable" });
    expect(d?.ask.found).toContain(LAST);
    const yes: Choice = {
      choice: "approve",
      proposalHash: d?.proposal?.hash ?? "",
    };
    expect(await s.answer(askId, yes)).toMatchObject({ why: "refused" });
    await s.says(one, "take_over");
    expect(await s.answer(askId, yes)).toEqual({ ok: true });
    settled.resolve();
    expect(await run).toBe("closed");
    expect(s.order.refunds).toHaveLength(1);
  });

  test("once the refund turns up, nobody says any more that it can", async () => {
    const s = await two();
    const other = await s.second();
    const one = await doubted(s);
    await s.says(one, "take_over");
    const { id } = await s.row(one.proposalId);
    giveBack(s.order, 2333, ["SUCCESS"], refundHat.lines, noteOf(id));
    await s.copy();
    const { order, changes } = await s.detail(other);
    expect(order?.elsewhere).toEqual([]);
    expect(changes).toContain("$23.33 more was refunded.");
  });

  test("nor of a cancellation, once the order is cancelled", async () => {
    const s = await two(packing());
    const other = await s.second();
    const one = await doubted(s, cancelIt);
    await s.says(one, "take_over");
    expect((await s.detail(other)).order?.elsewhere).toEqual([
      DENIED("cancellation"),
    ]);
    const { id } = await s.row(one.proposalId);
    cancelAtShopify(s.order, noteOf(id));
    await s.copy();
    expect((await s.detail(other)).order?.elsewhere).toEqual([]);
  });
});

describe("whoever has the other case, and may pay by hand", () => {
  const now = (s: Two, about: string, state: "taken_over" | "working") =>
    s.in((tx) => tx.update(cases).set({ state }).where(eq(cases.id, about)));
  /** What its page and a connected app say first, which has to be the same. */
  const first = async (s: Two, about: string, askId?: string) => {
    const page = await s.in((tx) => story(tx, about, s.admin));
    const app = async (name: string, id: string) =>
      ((await tools[name].run(s.admin, { id })) as { read_first?: string[] })
        .read_first ?? [];
    expect(await app("get_case", about)).toEqual(page?.left);
    if (askId) expect(await app("get_question", askId)).toEqual(page?.left);
    return page?.left;
  };
  const LOOK = " Look at order 1007 in Shopify before you refund anything.";

  test.each([
    ["refund", refundHat],
    ["cancellation", cancelIt],
  ])("hears of a %s of this order that nobody knows of, while it waits and once it is theirs", async (noun, p) => {
    const s = await two(p === cancelIt ? packing() : undefined);
    const one = await doubted(s, p);
    const other = await s.second(refundTent);
    const open = [`${OPEN(noun)}${LOOK}`];
    expect(await first(s, other.about, other.id)).toEqual(open);
    expect(await s.answer(other.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    expect(await first(s, other.about, other.id)).toEqual(open);
    await s.says(one, "take_over");
    expect(await first(s, other.about, other.id)).toEqual([DENIED(noun)]);
    // Nor does it go away with the words of this case.
    await owner.query("update cases set blanked_at = now() where id = $1", [
      other.about,
    ]);
    const blanked = await s.in((tx) => whatIsLeft(tx, other.about, s.admin));
    expect(blanked?.first).toEqual([DENIED(noun)]);
  });

  test("hears of it still once it turned up, or staff gave something: what the order has had", async () => {
    const s = await two();
    const one = await doubted(s);
    const other = await s.second(refundTent);
    await s.answer(other.id, { choice: "take_over" });
    const { id } = await s.row(one.proposalId);
    giveBack(
      s.order,
      2333,
      ["SUCCESS"],
      [{ lineId: "100702", quantity: 1 }],
      noteOf(id),
    );
    await s.copy();
    expect(await first(s, other.about, other.id)).toEqual([
      "Already on order 1007: $23.33 refunded. Look whether that covers this before you give more.",
    ]);
  });

  test("hears of all that staff gave on the order for another case", async () => {
    const s = await two();
    const other = await s.second(refundTent);
    const gave = (kind: "store_credit" | "replacement" | "return_label") =>
      s.in((tx) =>
        tx.insert(shopActions).values({
          workspaceId: s.workspaceId,
          id: `act_${kind}`,
          orderId: "100700",
          kind,
          amountCents: kind === "store_credit" ? 500 : null,
          lines: [],
        }),
      );
    await gave("store_credit");
    await gave("replacement");
    // A label gives nobody anything.
    await gave("return_label");
    await s.in((tx) => tx.update(shopOrders).set({ status: "cancelled" }));
    expect(await first(s, other.about, other.id)).toEqual([
      "Already on order 1007: cancelled, $5.00 given in store credit, 1 replacement sent. Look whether that covers this before you give more.",
    ]);
  });

  test("hears it where nobody drafted anything, of every order of the customer", async () => {
    const s = await two();
    await doubted(s);
    const about = await s.ticket();
    await copyFor(s.workspaceId, about);
    await now(s, about, "taken_over");
    expect(await first(s, about)).toEqual([
      `${OPEN("refund")}${LOOK}`.replaceAll("this order", "order 1007"),
    ]);
  });

  test("hears nothing where the other case has settled and done nothing, nor while Shepley is on it", async () => {
    const s = await two();
    const other = await s.second(refundTent);
    expect(await first(s, other.about, other.id)).toEqual([]);
    await doubted(s);
    await now(s, other.about, "working");
    expect(await first(s, other.about)).toEqual([]);
  });
});
