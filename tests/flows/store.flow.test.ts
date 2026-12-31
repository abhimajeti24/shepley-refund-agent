import type Anthropic from "@anthropic-ai/sdk";
import { waitForHook } from "@workflow/vitest";
import { desc, eq } from "drizzle-orm";
import { afterAll, describe, expect, test, vi } from "vitest";
import { getRun } from "workflow/api";
import { openCase } from "@/agent/cases";
import { POST as webhook } from "@/app/api/shopify/webhooks/route";
import type { Choice } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import { askWords } from "@/asks/words";
import { type Tx, withWorkspace } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  misfits as kept,
  limits,
  shopActions,
} from "@/db/schema";
import { answerAsk, startCase, stopAll, undo } from "@/flows/start";
import type { Proposal } from "@/shop/actions";
import type { Currency } from "@/shop/store";
import { noteOf } from "@/shopify/act";
import { copyFor } from "@/shopify/copy";
import { type Misfit, misfits, misfitWords } from "@/shopify/order";
import {
  cancelAtShopify,
  giveBack,
  refundAtShopify,
  WORDS,
} from "../../e2e/shopify-stand-in";
import { crew, drafts, reply } from "../helpers/crew";
import { owner } from "../helpers/db";
import {
  amount,
  inRupees,
  type orderAtShopify,
  plain,
  rowOf,
} from "../helpers/shopify";

// The steps run in this process, from a bundle of their own. It reads the same
// settings, so they lead to the same stand-in for Shopify.
const shopify = await vi.hoisted(async () =>
  (await import("../helpers/shopify")).startShopify(),
);
shopify.deliver = (message) => webhook(message);
afterAll(() => shopify.close());

const refund: Proposal = {
  action: "refund",
  orderNumber: 1007,
  lines: [{ lineId: "100702", quantity: 1 }],
  amountCents: 2333,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const TURNS = crew().length;

type Order = ReturnType<typeof orderAtShopify>;
/** A connected store with one order, and a ticket of who placed it, not started. */
async function store({
  order = plain(),
  message = "One of the hats came torn.",
  turns = crew(),
  currency,
}: {
  order?: Order;
  message?: string;
  turns?: Anthropic.Message[];
  currency?: Currency;
} = {}) {
  const shop = await shopify.ready(currency);
  const { workspaceId, admin } = shop;
  shop.it.orders = [order];
  const within = <T>(work: (tx: Tx) => Promise<T>) =>
    withWorkspace(workspaceId, work);
  const caseId = await within(async (tx) => {
    const id = await openCase(tx, {
      fromEmail: "mara@example.com",
      subject: "Torn hat",
      message,
    });
    await tx.update(cases).set({ replay: { turns } }).where(eq(cases.id, id));
    return id;
  });
  const answer = (askId: string, c: Choice) => answerAsk(admin, askId, c);
  return {
    ...shop,
    caseId,
    in: within,
    start: async () => (await startCase(workspaceId, caseId, true)).runId,
    /** The question that waits, once there is one that is not `before`. */
    asked: (before?: string, timeout = 40_000) =>
      vi.waitFor(
        () =>
          within(async (tx) => {
            const [c] = await tx.select({ state: cases.state }).from(cases);
            const [ask] = await tx
              .select()
              .from(asks)
              .orderBy(desc(asks.createdAt))
              .limit(1);
            expect(c.state).toBe("waiting");
            expect(ask?.id).toBeDefined();
            expect(ask.id).not.toBe(before);
            return ask;
          }),
        { timeout, interval: 100 },
      ),
    answer,
    approve: async (askId: string) => {
      const detail = await within((tx) => askDetail(tx, askId));
      const proposalHash = detail?.proposal?.hash ?? "";
      return answer(askId, { choice: "approve", proposalHash });
    },
    look: () =>
      within(async (tx) => {
        const [c] = await tx
          .select({ state: cases.state, reply: cases.reply })
          .from(cases);
        return {
          ...c,
          turns: await tx.$count(caseEvents, eq(caseEvents.kind, "model_turn")),
          sent: await tx.$count(executions),
          actions: await tx.$count(shopActions),
        };
      }),
  };
}
type Store = Awaited<ReturnType<typeof store>>;
const ended = (runId: string) =>
  vi.waitFor(async () => expect(await getRun(runId).status).toBe("completed"), {
    timeout: 40_000,
    interval: 100,
  });
const tokensOf = async ({ workspaceId }: Store) => {
  const { access_token, refresh_token } = await rowOf(workspaceId);
  return [access_token, refresh_token];
};
const why = async (s: Store, askId: string) => {
  const detail = await s.in((tx) => askDetail(tx, askId, true));
  if (!detail) throw new Error("no such ask");
  const hash = detail.proposal?.hash ?? "";
  return { ...askWords(detail), changes: detail.changes, hash };
};

/** Staff refund one of the hats in Shopify. Gives how that is told. */
function refundHat(order: Order) {
  order.displayFinancialStatus = "PARTIALLY_REFUNDED";
  order.totalRefundedSet = amount("23.33");
  order.refunds = [
    refundAtShopify(
      order.number,
      "23.33",
      ["SUCCESS"],
      [{ lineId: `${order.number}02`, quantity: 1 }],
    ) as Order["refunds"][number],
  ];
  return [
    "$23.33 more was refunded.",
    "1 more of Wool hat was refunded or replaced.",
  ];
}
const CHANGED = "The order changed while this waited:";
const WHY = "In a real shop a person approves everything.";

/** Longer ago than a copy is good for. */
const age = ({ workspaceId }: Store) =>
  owner.query(
    "update shop_customers set copied_at = copied_at - interval '61 seconds' where workspace_id = $1",
    [workspaceId],
  );

/**
 * Up to a question that a person says yes to while an admin has stopped all
 * runs. It was held for longer than a copy is good for once this is over.
 */
async function held(
  s: Store,
  yes: (askId: string) => Promise<unknown> = s.approve,
) {
  const runId = await s.start();
  const ask = await s.asked();
  await stopAll(s.admin, true);
  expect(await yes(ask.id)).toEqual({ ok: true });
  const [{ id }] = await s.in((tx) =>
    tx
      .select({ id: decisions.proposalId })
      .from(decisions)
      .where(eq(decisions.askId, ask.id)),
  );
  await waitForHook(getRun(runId), { token: `resume:${id}` });
  await age(s);
  s.it.calls = [];
  return { runId, ask };
}

/** An order that does not fit for exactly this reason. */
const odd: Record<Misfit, (o: Order) => void> = {
  unpaid: (o) => {
    o.displayFinancialStatus = "PENDING";
  },
  not_online: (o) => {
    o.sourceName = "pos";
  },
  several_payments: (o) => {
    o.transactions.push({ ...o.transactions[2], kind: "SALE" });
  },
  gift_card: (o) => {
    o.lineItems.nodes[1].isGiftCard = true;
  },
  several_parcels: (o) => {
    o.fulfillments.push({
      ...o.fulfillments[0],
      id: "gid://shopify/Fulfillment/100701",
    });
  },
  part_unsent: (o) => {
    o.lineItems.nodes[1].unfulfilledQuantity = 1;
  },
  other_currency: (o) => {
    o.presentmentCurrencyCode = "CAD";
  },
  odd_price: (o) => {
    o.lineItems.nodes[0].originalTotalSet = amount("100.005");
  },
  edited: (o) => {
    o.edited = true;
  },
  duties: (o) => {
    o.currentTotalDutiesSet = amount("3.0");
  },
  returning: (o) => {
    o.returnStatus = "IN_PROGRESS";
  },
  too_long: (o) => {
    o.lineItems.pageInfo.hasNextPage = true;
  },
  over_refunded: (o) => {
    o.totalRefundedSet = amount("148.87");
  },
  refund_open: (o) => {
    o.refunds = [
      refundAtShopify(900, "1.0", ["PENDING"]) as Order["refunds"][number],
    ];
  },
  cancelled_unrefunded: (o) => {
    o.cancelledAt = "2026-12-10T10:00:00Z";
  },
};

describe.concurrent("a ticket of a real store", () => {
  test("on an order that fits: the crew drafts, and a person approves", async () => {
    const s = await store();
    const runId = await s.start();
    const ask = await s.asked();
    expect(ask).toMatchObject({
      rule: "real_shop",
      question: "Reply without changing anything?",
      facts: { misfit: [], hidden: false },
    });
    expect(ask.proposalId).not.toBeNull();
    expect((await why(s, ask.id)).why).toEqual([
      "In a real shop a person approves everything.",
    ]);
    expect(await s.look()).toMatchObject({ turns: TURNS, sent: 0 });
    // Nothing goes out by itself after the five seconds for undo either.
    await new Promise((done) => setTimeout(done, 7_000));
    expect(await s.look()).toMatchObject({ state: "waiting", sent: 0 });
    expect(await s.approve(ask.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toEqual({
      state: "closed",
      reply: reply.reply,
      turns: TURNS,
      sent: 1,
      actions: 0,
    });
  });

  test("a refund that a person approves is made in Shopify, and closes the case", async () => {
    const order = plain();
    const s = await store({ order, turns: crew(refund) });
    const runId = await s.start();
    const ask = await s.asked();
    expect(s.it.refunds).toEqual([]);
    expect(await s.approve(ask.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: refund.reply,
      sent: 1,
      actions: 1,
    });
    expect(s.it.refunds).toHaveLength(1);
    expect(order.refunds).toHaveLength(1);
    expect(order.totalRefundedSet).toEqual(amount("23.33"));
  });

  // These wait for real, so they wait side by side.
  test.concurrent(
    "the answer to a refund is lost: the run looks again, and refunds once",
    {
      timeout: 110_000,
    },
    async () => {
      const order = plain();
      const s = await store({ order, turns: crew(refund) });
      const runId = await s.start();
      const ask = await s.asked();
      s.it.on = { Refund: ["lost"], Acted: [503] };
      expect(await s.approve(ask.id)).toEqual({ ok: true });
      await vi.waitFor(
        async () => expect(await getRun(runId).status).toBe("completed"),
        { timeout: 90_000, interval: 200 },
      );
      expect(await s.look()).toMatchObject({ state: "closed", actions: 1 });
      expect(s.it.refunds).toHaveLength(1);
      expect(order.refunds).toHaveLength(1);
      // Nobody was asked twice.
      expect(await s.in((tx) => tx.$count(asks))).toBe(1);
    },
  );

  test.concurrent(
    "nobody can say what became of a refund after every try: a person is asked, and what turns up later is on the order and pays nobody twice",
    { timeout: 200_000 },
    async () => {
      const order = plain();
      const s = await store({ order, turns: crew(refund) });
      const runId = await s.start();
      const first = await s.asked();
      s.it.on.Refund = ["unheard"];
      s.it.calls = [];
      expect(await s.approve(first.id)).toEqual({ ok: true });
      await vi.waitFor(() => expect(s.it.calls).toContain("Refund"), {
        timeout: 40_000,
        interval: 50,
      });
      // So it is not sent once more, and the run comes to its last try.
      await stopAll(s.admin, true);
      const ask = await s.asked(first.id, 150_000);
      expect(ask).toMatchObject({
        rule: "in_doubt",
        question:
          "I can't tell whether this refund went out. Please look in Shopify.",
        proposalId: first.proposalId,
      });
      expect(ask.found[0]).toMatch(
        /^I started this on .*: a refund of \$23\.33 on order 1007\.$/,
      );
      const no = await s.answer(ask.id, { choice: "take_over" });
      expect(no).toEqual({ ok: true });
      await ended(runId);
      await stopAll(s.admin, false);
      const [{ id }] = await s.in((tx) => tx.select().from(executions));
      giveBack(order, 2333, ["SUCCESS"], refund.lines, noteOf(id));
      await copyFor(s.workspaceId, s.caseId);
      expect(await s.look()).toMatchObject({
        state: "taken_over",
        reply: null,
        sent: 1,
        actions: 1,
      });
      expect(s.it.refunds).toEqual([]);
    },
  );

  const cancelIt: Proposal = {
    action: "cancel_order",
    orderNumber: 1007,
    lines: [],
    amountCents: 14886,
    clauses: ["6.1"],
    reply: "Your order is cancelled.",
  };
  /** A question about cancelling an order that is still being packed. */
  async function toCancel() {
    const order = plain();
    order.fulfillments = [];
    const message = "Please cancel my order.";
    const s = await store({ order, message, turns: crew(cancelIt) });
    const runId = await s.start();
    return { s, order, runId, ask: await s.asked() };
  }

  test.concurrent(
    "a cancellation that a person approves is asked for once, and closes the case when its job is done",
    { timeout: 170_000 },
    async () => {
      const { s, order, runId, ask } = await toCancel();
      expect(s.it.cancels).toEqual([]);
      // Shopify begins only after the first looks for it.
      s.it.held = ["Job"];
      s.it.calls = [];
      expect(await s.approve(ask.id)).toEqual({ ok: true });
      await vi.waitFor(
        () =>
          expect(
            s.it.calls.filter((c) => c === "Cancellation").length,
          ).toBeGreaterThanOrEqual(5),
        // The first four take 7 seconds, and the run tries again after 30.
        { timeout: 100_000, interval: 100 },
      );
      expect(await s.look()).toMatchObject({ state: "working", actions: 0 });
      s.it.held = [];
      await vi.waitFor(
        async () => expect(await getRun(runId).status).toBe("completed"),
        { timeout: 60_000, interval: 200 },
      );
      // The cancellation, and the refund that Shopify made with it.
      expect(await s.look()).toMatchObject({
        state: "closed",
        reply: cancelIt.reply,
        sent: 1,
        actions: 2,
      });
      expect(s.it.cancels).toHaveLength(1);
      expect(order.refunds).toHaveLength(1);
      expect(await s.in((tx) => tx.$count(asks))).toBe(1);
    },
  );

  test("staff cancel the order while ours is on its way: a person is asked, and their word closes the case", async () => {
    const { s, order, runId, ask } = await toCancel();
    s.it.held = ["Cancel"];
    s.it.calls = [];
    expect(await s.approve(ask.id)).toEqual({ ok: true });
    await vi.waitFor(() => expect(s.it.calls).toContain("Cancel"), {
      timeout: 40_000,
      interval: 50,
    });
    cancelAtShopify(order, null);
    s.it.held = [];
    const doubt = await s.asked(ask.id);
    expect(doubt).toMatchObject({
      rule: "in_doubt",
      question:
        "I can't tell whether this cancellation went out. Please look in Shopify.",
    });
    expect(doubt.found).toContain("Order 1007 was cancelled, but not by me.");
    expect(await s.look()).toMatchObject({ state: "waiting", reply: null });
    expect(await s.answer(doubt.id, { choice: "went_out" })).toEqual({
      ok: true,
    });
    await ended(runId);
    // Theirs, and the refund that Shopify made with the cancellation.
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: cancelIt.reply,
      actions: 2,
    });
    expect(s.it.cancels).toHaveLength(1);
  });

  test("the app may refund no more: a person is asked at once, and nothing goes out after they say that it didn't", async () => {
    const order = plain();
    const s = await store({ order, turns: crew(refund) });
    const runId = await s.start();
    const first = await s.asked();
    s.it.denied = ["refundCreate"];
    expect(await s.approve(first.id)).toEqual({ ok: true });
    const ask = await s.asked(first.id);
    expect(ask).toMatchObject({ rule: "in_doubt" });
    s.it.denied = [];
    expect(await s.approve(ask.id)).toMatchObject({ why: "refused" });
    expect(await s.answer(ask.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
    expect(await s.look()).toMatchObject({
      state: "taken_over",
      reply: null,
      actions: 0,
    });
    expect(s.it.refunds).toEqual([]);
    expect(order.refunds).toEqual([]);
  });

  test("Shopify refuses a cancellation: a person reads its words, and can approve it again", async () => {
    const { s, runId, ask } = await toCancel();
    s.it.on.Cancel = ["refused"];
    expect(await s.approve(ask.id)).toEqual({ ok: true });
    const again = await s.asked(ask.id);
    expect(again).toMatchObject({
      rule: "unable",
      proposalId: ask.proposalId,
      found: [`Shopify said: ${WORDS}`],
    });
    expect(await s.approve(again.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({ state: "closed", actions: 2 });
  });

  test("Shopify refuses a refund: a person reads its words, and can approve it again", async () => {
    const s = await store({ turns: crew(refund) });
    const runId = await s.start();
    const first = await s.asked();
    s.it.on.Refund = ["refused"];
    expect(await s.approve(first.id)).toEqual({ ok: true });
    const again = await s.asked(first.id);
    expect(again).toMatchObject({
      rule: "unable",
      proposalId: first.proposalId,
      question: "This could not be carried out. What should happen?",
      found: [`Shopify said: ${WORDS}`],
    });
    // On the page and in the mail too.
    expect((await why(s, again.id)).found).toContain(`Shopify said: ${WORDS}`);
    expect(await s.approve(again.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({ state: "closed", actions: 1 });
    const keys = s.it.refunds.map((r) => r.key);
    expect(new Set(keys).size).toBe(2);
  });

  const again: Proposal = {
    ...refund,
    action: "replacement",
    amountCents: null,
    reply: "A new hat is on its way.",
  };

  test("a replacement that staff sent in Shopify closes the case, though the order changed and the yes was held", async () => {
    const order = plain();
    const s = await store({ order, turns: crew(again) });
    const { runId, ask } = await held(s, async (askId) => {
      odd.returning(order);
      return s.approve(askId);
    });
    expect(ask).toMatchObject({
      rule: "real_shop",
      question: "Send a replacement for order 1007 in Shopify?",
      wouldDo:
        'Send a replacement for order 1007 in Shopify, and reply: "A new hat is on its way."',
    });
    expect(await s.look()).toMatchObject({
      state: "working",
      reply: null,
      sent: 0,
      actions: 0,
    });
    // Neither the yes nor what follows asks Shopify anything.
    s.it.next = [503, 503, 503];
    await stopAll(s.admin, false);
    await ended(runId);
    expect(s.it.calls).toEqual([]);
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: again.reply,
      sent: 1,
      actions: 1,
    });
    expect(await s.in((tx) => tx.$count(asks))).toBe(1);
  });

  test("taken back in time, it is asked again with what to do in Shopify, and can be done after all", async () => {
    const s = await store({ turns: crew(again) });
    const runId = await s.start();
    const first = await s.asked();
    expect(await s.approve(first.id)).toEqual({ ok: true });
    expect(await undo(s.admin, first.id)).toBe("undone");
    const next = await s.asked(first.id);
    expect(next).toMatchObject({
      rule: "taken_back",
      proposalId: first.proposalId,
      question:
        "You stopped this before the case closed. Take it back in Shopify too. What should happen instead?",
      found: [],
    });
    expect(await s.look()).toMatchObject({ sent: 0, actions: 0, reply: null });
    expect(await s.approve(next.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({
      state: "closed",
      sent: 1,
      actions: 1,
    });
  });

  test.each(
    misfits,
  )("%s: a person has it, and no model was asked", async (reason) => {
    const order = plain();
    odd[reason](order);
    const s = await store({ order });
    const runId = await s.start();
    const ask = await s.asked();
    expect(ask).toMatchObject({
      rule: "does_not_fit",
      question: "I can't work on order 1007, so this one is yours.",
      found: [
        misfitWords[reason](1007),
        // The question says itself what went back without a time.
        ...(reason === "over_refunded"
          ? ["$148.87 of order 1007 was refunded."]
          : []),
      ],
      proposalId: null,
    });
    expect(await s.look()).toMatchObject({ turns: 0, sent: 0 });
    const counted = await s.in((tx) =>
      tx.select({ caseId: kept.caseId, reason: kept.reason }).from(kept),
    );
    expect(counted).toEqual([{ caseId: s.caseId, reason }]);
    expect(
      await s.answer(ask.id, { choice: "decline", reason: "Try." }),
    ).toMatchObject({ why: "refused" });
    expect(await s.answer(ask.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
    expect(await s.look()).toMatchObject({ state: "taken_over", turns: 0 });
  });

  test("on an order that nobody can see: a person has it, and no model was asked", async () => {
    const s = await store({ message: "Where is order 1010?" });
    await s.start();
    const ask = await s.asked();
    expect(ask).toMatchObject({
      rule: "unseen_order",
      question:
        "I can't see order 1010 among this customer's orders of the last 60 days.",
      // It is said once.
      found: [],
    });
    expect(await s.look()).toMatchObject({ turns: 0 });
  });

  test("an order that only the crew's reading names is told with its question, once", async () => {
    const s = await store({
      message: "The hat of order number one thousand and ten is torn.",
      turns: crew({ ...reply, orderNumber: null }, [1010]),
    });
    await s.start();
    const ask = await s.asked();
    expect(ask).toMatchObject({ rule: "real_shop" });
    expect(ask.found.filter((f) => f.startsWith("I can't see order"))).toEqual([
      "I can't see order 1010 among this customer's orders of the last 60 days.",
    ]);
    // After a no, the reading stands: no model is asked again.
    expect(
      await s.answer(ask.id, { choice: "decline", reason: "Not this." }),
    ).toEqual({ ok: true });
    expect(await s.asked(ask.id)).toMatchObject({ rule: "unseen_order" });
    expect(await s.look()).toMatchObject({ turns: TURNS });
  });

  test("a number that names no order holds nothing up", async () => {
    const s = await store({ message: "I paid 1007 rupees on 12 2026." });
    await s.start();
    const ask = await s.asked();
    expect(ask).toMatchObject({ rule: "real_shop" });
    expect(ask.found.join(" ")).not.toContain("can't see");
  });

  test.each([
    ["real_shop", "Refund ₹23.33 on order 1007?"],
    ["broken", "I couldn't finish this one. What should happen?"],
  ])("a store of rupees is asked in rupees: %s", async (rule, question) => {
    const s = await store({
      order: inRupees(plain()),
      turns: crew(refund),
      currency: "INR",
    });
    // The case has its book already, so only the gate stumbles over these.
    if (rule === "broken")
      await s.in((tx) =>
        tx.insert(limits).values({
          workspaceId: s.workspaceId,
          version: 1,
          values: { refund: null },
          author: "u1",
        }),
      );
    await s.start();
    expect(await s.asked()).toMatchObject({
      rule,
      question,
      wouldDo: expect.stringContaining("Refund ₹23.33 on order 1007"),
    });
  });

  test("after a no, the order is copied anew before the crew goes on", async () => {
    const order = plain();
    const s = await store({ order, turns: [...crew(), ...drafts(reply)] });
    await s.start();
    const first = await s.asked();
    order.edited = true;
    expect(
      await s.answer(first.id, { choice: "decline", reason: "Not this." }),
    ).toEqual({ ok: true });
    expect(await s.asked(first.id)).toMatchObject({ rule: "does_not_fit" });
    expect(await s.look()).toMatchObject({ turns: TURNS });
  });

  test(
    "Shopify is down three times and back: the crew works, and nobody was asked",
    {
      timeout: 170_000,
    },
    async () => {
      const s = await store();
      s.it.next = [503, 503, 503];
      await s.start();
      expect(await s.asked(undefined, 150_000)).toMatchObject({
        rule: "real_shop",
      });
      expect(s.it.next).toEqual([]);
      expect(await s.in((tx) => tx.$count(asks))).toBe(1);
    },
  );

  test(
    "Shopify is down for good: a person has it, and their no tries again",
    {
      timeout: 170_000,
    },
    async () => {
      const s = await store({ message: "Where is order 1007?" });
      s.it.next = [503, 503, 503, 503];
      s.it.calls = [];
      await s.start();
      const ask = await s.asked(undefined, 150_000);
      expect(ask).toMatchObject({
        rule: "shopify_down",
        question:
          "I couldn't copy the orders from Shopify, so this one is yours.",
        proposalId: null,
        // Nobody looked, so nothing is said of what can be seen.
        found: [],
      });
      expect(s.it.calls).toEqual(Array(4).fill("Sender"));
      expect(await s.look()).toMatchObject({ turns: 0 });
      expect(
        await s.answer(ask.id, { choice: "decline", reason: "It is back." }),
      ).toEqual({ ok: true });
      expect(await s.asked(ask.id)).toMatchObject({ rule: "real_shop" });
    },
  );

  test("the app was removed before the crew starts", async () => {
    const s = await store({ message: "Where is order 1007?" });
    expect((await shopify.remove(s.address))?.status).toBe(200);
    const runId = await s.start();
    const ask = await s.asked();
    expect(ask).toMatchObject({
      rule: "store_gone",
      question: "Shopify no longer lets me in, so this one is yours.",
      found: [],
    });
    expect(await tokensOf(s)).toEqual([null, null]);
    expect(await s.look()).toMatchObject({ turns: 0 });
    expect(await s.answer(ask.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
  });

  test.each([
    ["whom nobody knows yet", false],
    // Opening the case finds them by their address, without asking Shopify.
    ["who wrote last week", true],
  ])("a reply that is stopped before Shopify was ever asked, to a customer %s: still nothing is said of what can be seen", async (_, known) => {
    const s = await store({ message: "Where is order 1007?" });
    if (known)
      await owner.query(
        `with c as (
           insert into shop_customers (workspace_id, id, name, email, created_at, copied_at)
           select workspace_id, '77', 'Mara', from_email, now(), now() - interval '7 days'
           from cases where id = $1 returning id
         ) update cases set customer_id = c.id from c where cases.id = $1`,
        [s.caseId],
      );
    await shopify.remove(s.address);
    const runId = await s.start();
    const ask = await s.asked();
    const proposal = { ...reply, orderNumber: null, reply: "We will look." };
    expect(
      await s.answer(ask.id, {
        choice: "change",
        proposal,
        seenHash: "",
        facts: null,
      }),
    ).toEqual({ ok: true });
    expect(await undo(s.admin, ask.id)).toBe("undone");
    const again = await s.asked(ask.id);
    expect(again).toMatchObject({ rule: "undone", found: [] });
    expect(await s.answer(again.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
  });

  test("the app is removed while the question waits", async () => {
    const s = await store();
    const runId = await s.start();
    const ask = await s.asked();
    expect((await shopify.remove(s.address))?.status).toBe(200);
    expect(await tokensOf(s)).toEqual([null, null]);
    expect(await s.approve(ask.id)).toMatchObject({
      why: "refused",
      problem:
        "Shopify no longer lets Shepley in, so the order can't be checked. Take this case over.",
    });
    expect(await s.look()).toMatchObject({ state: "waiting", sent: 0 });
    // A no sends it back to work, and there a person has it again.
    expect(
      await s.answer(ask.id, { choice: "decline", reason: "Not this." }),
    ).toEqual({ ok: true });
    const again = await s.asked(ask.id);
    expect(again).toMatchObject({ rule: "store_gone" });
    expect(await s.answer(again.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
    expect(await s.look()).toMatchObject({ turns: TURNS, sent: 0 });
  });

  test.each([
    ["names its order", 1007],
    // The crew names it on some replies and not on others.
    ["names none", null],
  ])("staff refund the order while a reply waits that %s: it is asked again", async (_, orderNumber) => {
    const order = plain();
    const s = await store({ order, turns: crew({ ...reply, orderNumber }) });
    const runId = await s.start();
    const first = await s.asked();
    expect((await why(s, first.id)).changes).toEqual([]);
    const changes = refundHat(order);
    await copyFor(s.workspaceId, s.caseId);
    expect((await why(s, first.id)).changes).toEqual(changes);
    expect(await s.approve(first.id)).toEqual({
      ok: false,
      why: "facts_changed",
      changes,
    });
    const again = await s.asked(first.id);
    expect(again).toMatchObject({
      rule: "real_shop",
      proposalId: first.proposalId,
    });
    expect(again.found).toEqual([
      "The order changed while this waited:",
      ...changes,
      "In a real shop a person approves everything.",
    ]);
    expect(await s.look()).toMatchObject({ state: "waiting", sent: 0 });
    expect((await why(s, again.id)).changes).toEqual([]);
    expect(await s.approve(again.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({ state: "closed", sent: 1 });
  });

  test("nobody in Shopify has the sender's address any more: a yes is asked again", async () => {
    const s = await store();
    const runId = await s.start();
    const first = await s.asked();
    const changes = ["The order is no longer among those Shopify shows me."];
    s.it.customers = [];
    expect(await s.approve(first.id)).toEqual({
      ok: false,
      why: "facts_changed",
      changes,
    });
    const again = await s.asked(first.id);
    expect(again).toMatchObject({
      rule: "real_shop",
      proposalId: first.proposalId,
      found: [
        "I can't see order 1007 among this customer's orders of the last 60 days.",
        CHANGED,
        ...changes,
        WHY,
      ],
    });
    // They were told, so now it is up to them.
    expect(await s.approve(again.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({ state: "closed" });
  });

  test("staff refund the order after a yes that is held: it is asked again", async () => {
    const order = plain();
    const s = await store({ order });
    const { runId, ask } = await held(s);
    const changes = refundHat(order);
    await stopAll(s.admin, false);
    const again = await s.asked(ask.id);
    expect(again).toMatchObject({
      rule: "real_shop",
      proposalId: ask.proposalId,
      found: [CHANGED, ...changes, WHY],
    });
    expect(await s.look()).toMatchObject({ state: "waiting", reply: null });
    expect(await s.approve(again.id)).toEqual({ ok: true });
    await ended(runId);
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: reply.reply,
    });
  });

  test("staff refund a part after a yes to a cancellation that is held: it is asked again, with what changed", async () => {
    const order = plain();
    order.fulfillments = [];
    const s = await store({ order, turns: crew(cancelIt) });
    const { ask } = await held(s);
    const changes = refundHat(order);
    await stopAll(s.admin, false);
    const again = await s.asked(ask.id);
    // Not that it could not be carried out: Shopify was never asked for it.
    expect(again).toMatchObject({
      rule: "refused",
      proposalId: ask.proposalId,
      found: [
        CHANGED,
        ...changes,
        "The amount must be above zero and at most $125.53.",
      ],
    });
    expect(s.it.calls).not.toContain("Cancellation");
    expect(s.it.cancels).toEqual([]);
  });

  test("nothing changed while a yes was held: it goes out after one more copy", async () => {
    const s = await store();
    const { runId } = await held(s);
    await stopAll(s.admin, false);
    await ended(runId);
    expect(await s.look()).toMatchObject({ state: "closed", sent: 1 });
    expect(s.it.calls).toEqual(["Sender", "OneOrder"]);
  });

  test(
    "two cases of one order are approved while an admin has stopped all runs: resumed, one is refunded and the other asked again",
    { timeout: 200_000 },
    async () => {
      const order = plain();
      const s = await store({ order, turns: crew(refund) });
      const other = await s.in(async (tx) => {
        const id = await openCase(tx, {
          fromEmail: "mara@example.com",
          subject: "Torn hat again",
          message: "Did you get my mail? One of the hats came torn.",
        });
        const replay = { turns: crew(refund) };
        await tx.update(cases).set({ replay }).where(eq(cases.id, id));
        return id;
      });
      /** The questions of one case, the newest last. */
      const asksOf = (caseId: string) =>
        s.in((tx) =>
          tx
            .select()
            .from(asks)
            .where(eq(asks.caseId, caseId))
            .orderBy(asks.createdAt),
        );
      const both = [s.caseId, other];
      const runs = await Promise.all(
        both.map(
          async (id) => (await startCase(s.workspaceId, id, true)).runId,
        ),
      );
      const most = { timeout: 40_000, interval: 100 };
      for (const id of both)
        await vi.waitFor(
          async () => expect(await asksOf(id)).toHaveLength(1),
          most,
        );
      await stopAll(s.admin, true);
      for (const [i, id] of both.entries()) {
        const [{ id: askId, proposalId }] = await asksOf(id);
        expect(await s.approve(askId)).toEqual({ ok: true });
        const token = `resume:${proposalId}`;
        await waitForHook(getRun(runs[i]), { token });
      }
      // The first one is still at it when the second gets there.
      s.it.held = ["Refund"];
      s.it.calls = [];
      await stopAll(s.admin, false);
      const paid = () => s.it.calls.filter((c) => c === "Payment");
      await vi.waitFor(() => expect(paid()).toHaveLength(2), most);
      await vi.waitFor(() => expect(s.it.refunds).toHaveLength(1), most);
      s.it.held = [];

      // The second comes again after half a minute.
      const states = () =>
        s.in(async (tx) =>
          (await tx.select({ state: cases.state }).from(cases))
            .map((c) => c.state)
            .toSorted(),
        );
      await vi.waitFor(
        async () => expect(await states()).toEqual(["closed", "waiting"]),
        { timeout: 150_000, interval: 200 },
      );
      expect(order.refunds).toHaveLength(1);
      expect(s.it.refunds).toHaveLength(1);
      const all = await Promise.all(both.map(asksOf));
      expect(all.map((a) => a.length).toSorted()).toEqual([1, 2]);
      const again = all.find((a) => a.length === 2)?.[1];
      expect(again).toMatchObject({
        found: [
          CHANGED,
          "$23.33 more was refunded.",
          "That refund came after the customer wrote.",
          "1 more of Wool hat was refunded or replaced.",
          WHY,
        ],
      });
    },
  );

  test("a reply that a person wrote rests on their word, however long it was held", async () => {
    const order = plain();
    const s = await store({ order });
    const { runId } = await held(s, async (askId) =>
      s.answer(askId, {
        choice: "change",
        proposal: { ...reply, orderNumber: null, reply: "My own words." },
        seenHash: (await why(s, askId)).hash,
      }),
    );
    refundHat(order);
    await copyFor(s.workspaceId, s.caseId);
    await age(s);
    s.it.calls = [];
    await stopAll(s.admin, false);
    await ended(runId);
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: "My own words.",
    });
    expect(s.it.calls).toEqual([]);
  });

  test(
    "Shopify is down when a held yes goes on: a person has it with its draft",
    { timeout: 170_000 },
    async () => {
      const s = await store({ message: "Where is order 1007?" });
      const { runId, ask } = await held(s);
      s.it.next = [503, 503, 503, 503];
      await stopAll(s.admin, false);
      const again = await s.asked(ask.id, 150_000);
      expect(again).toMatchObject({
        rule: "shopify_down",
        question:
          "I couldn't copy the orders from Shopify, so this one is yours.",
        proposalId: ask.proposalId,
        found: [],
        wouldDo: ask.wouldDo,
      });
      expect(s.it.calls).toEqual(Array(4).fill("Sender"));
      expect(await s.look()).toMatchObject({ sent: 0 });
      expect(await s.approve(again.id)).toEqual({ ok: true });
      await ended(runId);
      expect(await s.look()).toMatchObject({ state: "closed", sent: 1 });
    },
  );

  test("the app was removed while a yes was held: a person has it with its draft", async () => {
    const s = await store({ message: "Where is order 1007?" });
    const { runId, ask } = await held(s);
    expect((await shopify.remove(s.address))?.status).toBe(200);
    await stopAll(s.admin, false);
    const again = await s.asked(ask.id);
    expect(again).toMatchObject({
      rule: "store_gone",
      question: "Shopify no longer lets me in, so this one is yours.",
      proposalId: ask.proposalId,
      found: [],
    });
    expect(await s.look()).toMatchObject({ sent: 0 });
    expect(await s.answer(again.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
  });

  test("a held yes is taken back, and the app is removed: the question tells of the stop", async () => {
    const s = await store();
    const { runId, ask } = await held(s);
    expect(await undo(s.admin, ask.id)).toBe("undone");
    expect((await shopify.remove(s.address))?.status).toBe(200);
    await stopAll(s.admin, false);
    const again = await s.asked(ask.id);
    expect(again).toMatchObject({
      rule: "undone",
      question:
        "You stopped this before it went out. What should happen instead?",
      proposalId: ask.proposalId,
    });
    expect(await s.look()).toMatchObject({ sent: 0 });
    expect(await s.answer(again.id, { choice: "take_over" })).toEqual({
      ok: true,
    });
    await ended(runId);
  });

  test("staff refund the order before a no: the next question says so, once", async () => {
    const order = plain();
    // The first names no order, so its question rests on their only one.
    const hello = { ...reply, orderNumber: null, reply: "Hello." };
    const s = await store({
      order,
      turns: [...crew(hello), ...drafts(reply), ...drafts(hello)],
    });
    await s.start();
    const first = await s.asked();
    const changes = refundHat(order);
    const no = { choice: "decline", reason: "Say hello first." } as const;
    expect(await s.answer(first.id, no)).toEqual({ ok: true });
    const second = await s.asked(first.id);
    expect(second.found.slice(0, 3)).toEqual([CHANGED, ...changes]);
    expect(second.found.filter((f) => f === CHANGED)).toHaveLength(1);
    expect(second.proposalId).not.toBe(first.proposalId);
    // It was said, and the question after that starts from here.
    expect((await why(s, second.id)).changes).toEqual([]);
    expect(await s.answer(second.id, no)).toEqual({ ok: true });
    const third = await s.asked(second.id);
    expect(third.found).not.toContain(CHANGED);
  });

  test.each<[string, (s: Store, order: Order) => string[]]>([
    [
      "has a second order now",
      (s, order) => {
        s.it.orders = [order, plain(1008)];
        return refundHat(order);
      },
    ],
    [
      "is gone from Shopify",
      (s) => {
        s.it.customers = [];
        return ["The order is no longer among those Shopify shows me."];
      },
    ],
  ])("after a no the customer %s: a draft that names no order rests on the last one's", async (_, happens) => {
    // Neither the draft nor the crew's reading says which order is meant.
    const [order, hello] = [plain(), { ...reply, orderNumber: null }];
    const s = await store({
      order,
      turns: [...crew(hello, []), ...drafts(hello), ...drafts(hello)],
    });
    await s.start();
    const first = await s.asked();
    expect(first.facts).toMatchObject({ orderNumber: 1007 });
    const changes = happens(s, order);
    const no = { choice: "decline", reason: "Say it again." } as const;
    expect(await s.answer(first.id, no)).toEqual({ ok: true });
    const second = await s.asked(first.id);
    const saidNo = "You said no to this before.";
    expect(second.found).toEqual([CHANGED, ...changes, saidNo]);
    expect(second.facts).toMatchObject({ orderNumber: 1007 });
    // It was said, and this one starts from here.
    expect((await why(s, second.id)).changes).toEqual([]);
    expect(await s.answer(second.id, no)).toEqual({ ok: true });
    expect((await s.asked(second.id)).found).toEqual([saidNo]);
  });

  test("what staff did is told of the order that is asked about, not of another", async () => {
    const [order, other] = [plain(), plain(1008)];
    refundHat(other);
    const s = await store({
      turns: [
        ...crew(),
        ...drafts({ ...reply, orderNumber: 1008 }),
        ...drafts({ ...reply, reply: "Hello." }),
      ],
    });
    s.it.orders = [order, other];
    await s.start();
    const first = await s.asked();
    const changes = refundHat(order);
    const no = { choice: "decline", reason: "Not that one." } as const;
    expect(await s.answer(first.id, no)).toEqual({ ok: true });
    const second = await s.asked(first.id);
    expect(second.found).not.toContain(CHANGED);
    expect(await s.answer(second.id, no)).toEqual({ ok: true });
    const third = await s.asked(second.id);
    expect(third.found.slice(0, 3)).toEqual([CHANGED, ...changes]);
  });
});
