import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { notFilled, read } from "@/app/(app)/asks/finish";
import { whatIsLeft } from "@/app/(app)/cases/[id]/blanked";
import { story } from "@/app/(app)/cases/[id]/story";
import { factsOf } from "@/asks/asks";
import { askDetail } from "@/asks/queries";
import { askWords, headingOf } from "@/asks/words";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  shopActions,
} from "@/db/schema";
import { beforeSending } from "@/flows/before-crew";
import { caseFlow } from "@/flows/case";
import { answerAsk, undo } from "@/flows/start";
import { gate } from "@/gate/gate";
import { didWhat } from "@/lib/format";
import {
  checkProposal,
  forPeople,
  type Proposal,
  saveProposal,
} from "@/shop/actions";
import { firstInShopify, warnings } from "@/shop/by-hand";
import { possible } from "@/shop/left";
import { storeCreditOf } from "@/shop/queries";
import { refundAtShopify } from "../e2e/shopify-stand-in";
import { crew } from "./helpers/crew";
import { owner } from "./helpers/db";
import type { Order, Store } from "./helpers/in-store";
import { amount, inRupees, plain } from "./helpers/shopify";

// Store credit, a replacement and a return label: staff do them in Shopify and
// then say so with one press.
const { answers, byStaff, counts, refundHat, shopify, stops, store } =
  await vi.hoisted(() => import("./helpers/in-store"));

const credit: Proposal = {
  action: "store_credit",
  orderNumber: 1007,
  lines: [],
  amountCents: 500,
  clauses: ["7.1"],
  reply: "We gave you $5.00 in store credit.",
};
const hat = [{ lineId: "100702", quantity: 1 }];
const again: Proposal = {
  action: "replacement",
  orderNumber: 1007,
  lines: hat,
  amountCents: null,
  clauses: ["4.1"],
  reply: "A new hat is on its way.",
};
const label: Proposal = {
  ...again,
  action: "return_label",
  clauses: ["2.1"],
  reply: "Here is your label.",
};
/** Each with what doing it in Shopify makes of the order. */
const each: [string, Proposal, (order: Order) => void][] = [
  [
    "store credit",
    credit,
    (order) => {
      order.edited = true;
    },
  ],
  [
    "a replacement",
    again,
    (order) => {
      order.returnStatus = "IN_PROGRESS";
      order.edited = true;
    },
  ],
  [
    "a return label",
    label,
    (order) => {
      order.returnStatus = "IN_PROGRESS";
    },
  ],
];

const rows = (s: Store) => s.in((tx) => tx.select().from(shopActions));
/** Makes it a question about a ticket that nobody drafted for. */
const undrafted = (askId: string) =>
  owner.query(
    "update asks set proposal_id = null, facts = null where id = $1",
    [askId],
  );
const nothingWritten = async (s: Store) => {
  expect(await rows(s)).toEqual([]);
  expect((await s.look()).reply).toBeNull();
};
/** What a case that staff ended this way looks like. */
async function writtenOnce(
  s: Store,
  { proposalId }: { proposalId: string },
  p: Proposal,
) {
  const execution = await s.row(proposalId);
  expect(execution).toMatchObject({ state: "done", sentAt: null });
  expect(await rows(s)).toEqual([
    expect.objectContaining({
      kind: p.action,
      amountCents: p.amountCents,
      lines: p.lines,
      caseId: s.caseId,
      orderId: "100700",
      executionId: execution.id,
    }),
  ]);
  expect(await s.look()).toMatchObject({
    state: "closed",
    reply: p.reply,
    refundedInCopy: 0,
    refunds: 0,
    asked: 0,
  });
}

describe("what staff do in Shopify themselves", () => {
  test.each(
    each,
  )("%s closes the case, however the order looks after it", async (_, p, doIt) => {
    const s = await store();
    const asked = await s.ask(p);
    doIt(s.order);
    // The page of the question copies the order while they are at it.
    await s.copy();
    s.it.calls = [];
    expect(
      await s.answer(asked.id, { choice: "approve", proposalHash: asked.hash }),
    ).toEqual({ ok: true });
    // The reply is nobody's to pass on yet.
    await nothingWritten(s);
    expect(
      await beforeSending(s.workspaceId, asked.proposalId, asked.id, false),
    ).toBeNull();
    expect(await s.send(asked)).toBe("done");
    await writtenOnce(s, asked, p);
    expect(s.it.calls).toEqual([]);
    // The step can run once more.
    expect(await s.send(asked, true)).toBe("done");
    await writtenOnce(s, asked, p);
  });

  test("Shopify need not be there for it", async () => {
    const s = await store();
    const asked = await s.ask(credit);
    s.it.next = [503, 503, 503];
    await s.yes(asked);
    expect(await s.send(asked)).toBe("done");
    await writtenOnce(s, asked, credit);
  });

  test("two people press, and two steps run: it is written down once", async () => {
    const s = await store();
    const asked = await s.ask(again);
    const other = await shopify.member(s.workspaceId, "approver");
    const said = await Promise.all(
      [s.admin, other, s.admin].map((who) =>
        answerAsk(who, asked.id, {
          choice: "approve",
          proposalHash: asked.hash,
        }),
      ),
    );
    expect(said.filter((r) => typeof r === "object" && r.ok)).toHaveLength(1);
    expect(
      said.filter(
        (r) => typeof r === "object" && !r.ok && r.why === "answered",
      ),
    ).toHaveLength(2);
    expect(await Promise.all([1, 2, 3].map(() => s.send(asked)))).toEqual([
      "done",
      "done",
      "done",
    ]);
    await writtenOnce(s, asked, again);
  });

  test("a viewer cannot say it, and without a person's word nothing is written", async () => {
    const s = await store();
    const asked = await s.ask(credit);
    const viewer = await shopify.member(s.workspaceId, "viewer");
    expect(
      await answerAsk(viewer, asked.id, {
        choice: "approve",
        proposalHash: asked.hash,
      }),
    ).toBe("forbidden");
    const [[, , stop]] = stops;
    for (const on of [false, true]) {
      await stop(s, on);
      for (const id of [asked.id, null])
        expect(await s.send({ ...asked, id })).toBe("refused");
    }
    await nothingWritten(s);
    expect((await s.look()).executions).toEqual([]);
  });

  test("one that changed since it was opened is not taken", async () => {
    const s = await store();
    const { id } = await s.ask(credit);
    expect(
      await s.answer(id, { choice: "approve", proposalHash: "old" }),
    ).toMatchObject({ why: "stale" });
  });

  test("the stop for all shops does not hold it", async () => {
    const [[, , stop]] = stops;
    const s = await store();
    const asked = await s.ask(label);
    await stop(s, true);
    await s.yes(asked);
    expect(
      await beforeSending(s.workspaceId, asked.proposalId, asked.id, false),
    ).toBeNull();
    expect(await s.send(asked)).toBe("done");
    await writtenOnce(s, asked, label);
    // Nor what a person chose instead of a refund, which it would hold.
    const t = await store();
    const other = await t.ask(refundHat);
    await stop(t, true);
    const instead = (proposal: Proposal) =>
      t.answer(other.id, {
        choice: "change",
        proposal,
        seenHash: other.hash,
      });
    expect(await instead({ ...refundHat, amountCents: 100 })).toMatchObject({
      why: "refused",
    });
    expect(await instead(credit)).toEqual({ ok: true });
  });

  test("the shop's own pause makes it wait, and leaves nothing half done", async () => {
    const [, [, , pause]] = stops;
    const s = await store();
    const asked = await s.approved(credit);
    await pause(s, true);
    expect(await s.send(asked, true)).toBe("paused");
    await nothingWritten(s);
    expect((await s.look()).executions).toEqual([]);
    await pause(s, false);
    expect(await s.send(asked)).toBe("done");
    await writtenOnce(s, asked, credit);
  });

  test("beside something that may have gone out, it is not a second action", async () => {
    const s = await store();
    const first = await s.approved(refundHat);
    s.it.on.Refund = ["unheard"];
    await s.later(first);
    // Its run broke off, and a person gave store credit instead.
    const next = await s.askAgain(first);
    expect(
      await s.answer(next.id, {
        choice: "change",
        proposal: credit,
        seenHash: next.hash,
      }),
    ).toMatchObject({
      why: "refused",
      problem: expect.stringMatching(/^Something may have gone out/),
    });
    // Nor where such a word got past that.
    expect(await s.send(await s.slipped(credit))).toBe("refused");
    await nothingWritten(s);
  });
});

describe("taking it back", () => {
  test("in time: nothing is written, and it is asked again with what to do", async () => {
    const s = await store(plain());
    await s.in((tx) =>
      tx.update(cases).set({ replay: { turns: crew(again) } }),
    );
    let first = "";
    answers.push(
      async (askId) => {
        first = askId;
        const detail = await s.in((tx) => askDetail(tx, askId));
        const proposalHash = detail?.proposal?.hash ?? "";
        expect(
          await s.answer(askId, { choice: "approve", proposalHash }),
        ).toEqual({ ok: true });
        // They had done it already, and the order shows it.
        s.order.returnStatus = "IN_PROGRESS";
        s.order.edited = true;
        await s.copy();
        expect(await undo(s.admin, askId)).toBe("undone");
      },
      async (askId) => {
        expect(askId).not.toBe(first);
        await s.answer(askId, { choice: "take_over" });
      },
    );
    expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
    expect(await rows(s)).toEqual([]);
    const asked = await s.in((tx) =>
      tx.select().from(asks).orderBy(asks.createdAt),
    );
    expect(asked.map((a) => [a.rule, a.question])).toEqual([
      ["real_shop", "Send a replacement for order 1007 in Shopify?"],
      [
        "taken_back",
        "You stopped this before the case closed. Take it back in Shopify too. What should happen instead?",
      ],
    ]);
    const detail = await s.in((tx) => askDetail(tx, asked[1].id));
    if (!detail) throw new Error("no such ask");
    expect(headingOf(detail)).toBe("What was stopped");
    expect(askWords(detail).why).toEqual([
      "You stopped this before the case closed.",
    ]);
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    const texts = told?.entries.map((e) => e.text) ?? [];
    expect(texts).toContain("Asked: it was stopped before the case closed");
    expect(texts.join("\n")).not.toMatch(/went out|carry|sent/i);
    // It is taken back in Shopify too, so nobody hears that it is done.
    expect(told?.left).toEqual([]);
  });

  test("beside something that may have gone out, it is asked again without saying that it was not done", async () => {
    const s = await store(plain());
    await s.in((tx) =>
      tx.update(cases).set({ replay: { turns: crew(again) } }),
    );
    answers.push(
      async (askId) => {
        const detail = await s.in((tx) => askDetail(tx, askId));
        const proposalHash = detail?.proposal?.hash ?? "";
        await s.answer(askId, { choice: "approve", proposalHash });
        s.order.returnStatus = "IN_PROGRESS";
        await s.copy();
        await s.in(async (tx) => {
          const { id } = await saveProposal(tx, s.caseId, refundHat, "crew");
          await tx.insert(executions).values({
            workspaceId: s.workspaceId,
            id: `exe_${id}`,
            proposalId: id,
            state: "in_doubt",
          });
        });
      },
      async (askId) => s.answer(askId, { choice: "take_over" }),
    );
    expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
    await nothingWritten(s);
    const [, asked] = await s.in((tx) =>
      tx.select().from(asks).orderBy(asks.createdAt),
    );
    expect(asked).toMatchObject({
      rule: "not_closed",
      question:
        "I couldn't close this case with what was done in Shopify, as something else on it may have gone out. What should happen?",
    });
    const detail = await s.in((tx) => askDetail(tx, asked.id));
    if (!detail) throw new Error("no such ask");
    expect(headingOf(detail)).toBe("What was done in Shopify");
    expect(askWords(detail).why).toEqual([
      "Something else on this case may have gone out.",
    ]);
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    expect(told?.entries.map((e) => e.text)).toContain(
      "Asked: something else on the case may have gone out",
    );
  });

  test("one that was held again and again goes to a person, and nothing says that it did not go out", async () => {
    const s = await store(plain());
    await s.in((tx) =>
      tx.update(cases).set({ replay: { turns: crew(again) } }),
    );
    answers.push(async (askId) => {
      const detail = await s.in((tx) => askDetail(tx, askId));
      const proposalHash = detail?.proposal?.hash ?? "";
      await s.answer(askId, { choice: "approve", proposalHash });
      await stops[1][2](s, true);
    });
    expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
    await nothingWritten(s);
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    expect(told?.entries.at(-1)?.text).toMatch(/ said it is done in Shopify$/);
  });

  test("too late: the row stays", async () => {
    const s = await store();
    const asked = await s.approved(credit);
    expect(await s.send(asked)).toBe("done");
    expect(await undo(s.admin, asked.id)).toBe("too_late");
    await writtenOnce(s, asked, credit);
  });
});

describe("choosing it instead", () => {
  const change = (
    s: Store,
    { id, hash }: { id: string; hash: string },
    proposal: Proposal,
  ) => s.answer(id, { choice: "change", proposal, seenHash: hash });

  test.each(each)("%s, though it has changed the order", async (_, p, doIt) => {
    const s = await store();
    const asked = await s.ask(refundHat);
    doIt(s.order);
    await s.copy();
    s.it.calls = [];
    expect(await change(s, asked, p)).toEqual({ ok: true });
    expect(s.it.calls).toEqual([]);
  });

  test("on an order that the store no longer shows", async () => {
    const s = await store();
    const asked = await s.ask(credit);
    await owner.query(
      "update shop_orders set hidden = true where workspace_id = $1",
      [s.workspaceId],
    );
    expect(await change(s, asked, { ...credit, amountCents: 900 })).toEqual({
      ok: true,
    });
  });

  test("another amount is written down as it was chosen, and none above what was paid", async () => {
    const s = await store();
    const asked = await s.ask(credit);
    expect(
      await change(s, asked, { ...credit, amountCents: 14887 }),
    ).toMatchObject({
      why: "refused",
      problem: "At most $148.86 can be given, which is what the order cost.",
    });
    const more = { ...credit, amountCents: 900 };
    expect(await change(s, asked, more)).toEqual({ ok: true });
    const [{ proposalId }] = await s.in((tx) =>
      tx.select().from(decisions).where(eq(decisions.askId, asked.id)),
    );
    const chosen = { id: asked.id, proposalId: proposalId ?? "" };
    expect(await s.send(chosen)).toBe("done");
    await writtenOnce(s, chosen, more);
  });

  test("on a ticket nobody drafted for, though the order changed since it was chosen", async () => {
    const s = await store();
    const asked = await s.ask(refundHat);
    await undrafted(asked.id);
    const facts = await s.in((tx) => factsOf(tx, s.caseId, 1007));
    s.order.returnStatus = "IN_PROGRESS";
    await s.copy();
    const finish = (proposal: Proposal) =>
      s.answer(asked.id, { choice: "change", proposal, seenHash: "", facts });
    // Of what Shepley does itself, the order must be as it was.
    expect(await finish(refundHat)).toMatchObject({ ok: false });
    expect(await finish(label)).toEqual({ ok: true });
  });

  test("what the shop refused when it was asked is still refused", async () => {
    const s = await store();
    const asked = await s.ask({ ...credit, amountCents: 20000 });
    await owner.query("update asks set rule = 'refused' where id = $1", [
      asked.id,
    ]);
    expect(
      await s.answer(asked.id, { choice: "approve", proposalHash: asked.hash }),
    ).toMatchObject({
      why: "refused",
      problem: "At most $148.86 can be given, which is what the order cost.",
    });
    expect((await s.look()).state).toBe("waiting");
  });
});

describe("a person's word is refused only for what is impossible whatever happened since", () => {
  const RULES = [
    "real_shop",
    "facts_changed",
    "refused",
    "broken",
    "not_closed",
  ];
  const ruled = (askId: string, rule: string) =>
    owner.query("update asks set rule = $2 where id = $1", [askId, rule]);
  const hats = (quantity: number) => [{ lineId: "100702", quantity }];
  /** Every way to say it: a yes, a change of a refund, and finishing a ticket. */
  async function everyWay(
    s: Store,
    p: Proposal,
    is: (said: unknown, way: string) => void,
    meanwhile: () => Promise<unknown> = async () => {},
  ) {
    const yes = await Promise.all(
      RULES.map(async (rule) => {
        const ask = await s.ask(p, await s.ticket());
        await ruled(ask.id, rule);
        return { ask, rule };
      }),
    );
    const change = await Promise.all(
      RULES.map(async (rule) => {
        const ask = await s.ask(refundHat, await s.ticket());
        await ruled(ask.id, rule);
        return { ask, rule };
      }),
    );
    const finish = await s.ask(refundHat, await s.ticket());
    await undrafted(finish.id);
    const facts = await s.in((tx) => factsOf(tx, s.caseId, 1007));
    await meanwhile();
    for (const { ask, rule } of yes)
      is(
        await s.answer(ask.id, { choice: "approve", proposalHash: ask.hash }),
        `yes, ${rule}`,
      );
    for (const { ask, rule } of change)
      is(
        await s.answer(ask.id, {
          choice: "change",
          proposal: p,
          seenHash: ask.hash,
        }),
        `change, ${rule}`,
      );
    is(
      await s.answer(finish.id, {
        choice: "change",
        proposal: p,
        seenHash: "",
        facts,
      }),
      "finish",
    );
  }

  const NOT_THERE = "No such order: 4040.";
  const HAS_TWO = "Order 1007 has 2 of Wool hat, not 3.";
  test.each<[string, Proposal, string]>([
    ...[credit, again, label].map((p): [string, Proposal, string] => [
      `${p.action}: an order that is not there`,
      { ...p, orderNumber: 4040 },
      NOT_THERE,
    ]),
    ...[again, label].flatMap((p): [string, Proposal, string][] => [
      [
        `${p.action}: an item that is not on it`,
        { ...p, lines: [{ lineId: "999", quantity: 1 }] },
        "An item is not in order 1007.",
      ],
      [`${p.action}: more than was bought`, { ...p, lines: hats(3) }, HAS_TWO],
      [
        `${p.action}: more than was bought, in two parts`,
        { ...p, lines: [...hats(2), ...hats(1)] },
        HAS_TWO,
      ],
      [
        `${p.action}: none of an item`,
        { ...p, lines: hats(0) },
        "Choose at least one of Wool hat.",
      ],
    ]),
    [
      "store_credit: above what was paid",
      { ...credit, amountCents: 14887 },
      "At most $148.86 can be given, which is what the order cost.",
    ],
  ])("%s", async (_, p, problem) => {
    const s = await store();
    await everyWay(s, p, (said, way) =>
      expect(said, way).toEqual({ ok: false, why: "refused", problem }),
    );
    expect(await rows(s)).toEqual([]);
  });

  test("store_credit: nothing", async () => {
    const s = await store();
    const none = { ...credit, amountCents: 0 };
    for (const drafted of [true, false]) {
      const ask = await s.ask(refundHat, await s.ticket());
      if (!drafted) await undrafted(ask.id);
      expect(
        await s.answer(ask.id, {
          choice: "change",
          proposal: none,
          seenHash: ask.hash,
          facts: await s.in((tx) => factsOf(tx, s.caseId, 1007)),
        }),
      ).toEqual({
        ok: false,
        why: "refused",
        problem: "The amount must be above zero.",
      });
    }
  });

  test("an order of somebody else", async () => {
    const s = await store();
    await everyWay(
      s,
      credit,
      (said, way) =>
        expect(said, way).toMatchObject({ problem: "No such order: 1007." }),
      () =>
        owner.query(
          `with other as (
             insert into shop_customers (workspace_id, id, name, email, created_at)
             values ($1, 'other', 'Sam', 'sam@example.com', now()) returning id)
           update shop_orders set customer_id = other.id from other
           where workspace_id = $1`,
          [s.workspaceId],
        ),
    );
  });

  /** Staff took both hats off the bill and sent new ones. */
  const sentAgain = (order: Order) => {
    byStaff(order, "23.33");
    byStaff(order, "46.66");
    order.returnStatus = "IN_PROGRESS";
  };
  const onItsWay = (order: Order) => {
    Object.assign(order.fulfillments[0], {
      displayStatus: "IN_TRANSIT",
      deliveredAt: null,
    });
  };
  const edited = (order: Order) => {
    order.edited = true;
  };
  const cancelled = (order: Order) => {
    order.cancelledAt = "2026-12-20T10:00:00Z";
  };
  test.each<[string, Proposal, (order: Order) => void]>([
    [
      "hats taken off the bill and sent again",
      { ...again, lines: hats(2) },
      sentAgain,
    ],
    ["a label for them after that", { ...label, lines: hats(2) }, sentAgain],
    ["a label after the order is on its way again", label, onItsWay],
    ["a label for an order that was edited", label, edited],
    ["another hat for a cancelled order", again, cancelled],
    ["store credit after a refund", credit, sentAgain],
  ])("%s is taken, though the order shows it by now", async (_, p, doIt) => {
    const s = await store();
    await everyWay(
      s,
      p,
      (said, way) => expect(said, way).toEqual({ ok: true }),
      async () => {
        doIt(s.order);
        await s.copy();
      },
    );
  });

  test.each([
    credit,
    again,
    label,
  ])("$action on an order that Shopify shows no more is taken", async (p) => {
    const s = await store();
    await everyWay(
      s,
      p,
      (said, way) => expect(said, way).toEqual({ ok: true }),
      () =>
        owner.query(
          "update shop_orders set hidden = true where workspace_id = $1",
          [s.workspaceId],
        ),
    );
  });

  test("none of it reaches a refund, a cancellation or what the crew drafts", async () => {
    const s = await store();
    // Before the parcel arrived, so that a cancellation could be asked about.
    const asked = await s.ask(credit);
    sentAgain(s.order);
    onItsWay(s.order);
    await s.copy();
    const cancel: Proposal = {
      ...credit,
      action: "cancel_order",
      amountCents: 14886 - 4666,
    };
    for (const p of [refundHat, cancel]) {
      expect(
        await s.in((tx) => checkProposal(tx, s.caseId, p, "waiting", true)),
        p.action,
      ).toEqual(await s.in((tx) => checkProposal(tx, s.caseId, p, "waiting")));
      expect(
        await s.answer(asked.id, {
          choice: "change",
          proposal: p,
          seenHash: asked.hash,
        }),
        p.action,
      ).toMatchObject({ ok: false });
    }
    s.order.returnStatus = "NO_RETURN";
    await s.copy();
    const drafted = (p: Proposal) =>
      s.in((tx) => checkProposal(tx, s.caseId, p, "waiting"));
    expect(await drafted(again)).toEqual({
      ok: false,
      problem:
        "Line 100702 has 0 left to settle, not 1. The rest was refunded or replaced before.",
    });
    expect(await drafted(label)).toEqual({
      ok: false,
      problem: "Not delivered, so there is nothing to send back.",
    });
    expect(await drafted({ ...credit, amountCents: 14887 })).toEqual({
      ok: false,
      problem: "Amount must be between 1 and 14886 cents for store_credit.",
    });
  });
});

describe("once somebody may have done it", () => {
  const plainReply: Proposal = {
    ...again,
    action: "reply_only",
    orderNumber: null,
    lines: [],
    clauses: [],
    reply: "We are on it.",
  };
  const both = [{ lineId: "100702", quantity: 2 }];
  const gone: typeof each = [
    [
      "a replacement whose items were refunded since",
      { ...again, lines: both },
      (order) => {
        byStaff(order, "23.33");
        byStaff(order, "46.66");
      },
    ],
    [
      "a label with another parcel on its way",
      label,
      (order) => {
        Object.assign(order.fulfillments[0], {
          displayStatus: "IN_TRANSIT",
          deliveredAt: null,
        });
      },
    ],
  ];

  test.each([
    ...each,
    ...gone,
  ])("%s: put again after a change, it is no refusal and can be said to be done", async (_, p, doIt) => {
    const s = await store(plain());
    await s.in((tx) => tx.update(cases).set({ replay: { turns: crew(p) } }));
    const detailOf = async (askId: string) => {
      const found = await s.in((tx) => askDetail(tx, askId, true));
      if (!found?.proposal) throw new Error("no such ask");
      return { ...found, hash: found.proposal.hash };
    };
    let facts: string[] = [];
    const failed: unknown[] = [];
    /** The run waits for an answer whatever fails here. */
    const person = (work: (askId: string) => Promise<void>) =>
      answers.push((askId) =>
        work(askId).catch(async (e) => {
          failed.push(e);
          await s.answer(askId, { choice: "take_over" });
        }),
      );
    person(async (askId) => {
      const { hash, before } = await detailOf(askId);
      expect(before).toEqual([]);
      doIt(s.order);
      await s.copy();
      facts = (await detailOf(askId)).changes ?? [];
      expect(facts).not.toEqual([]);
      // A colleague would rather only write.
      expect(
        await s.answer(askId, {
          choice: "change",
          proposal: plainReply,
          seenHash: hash,
        }),
      ).toMatchObject({ why: "facts_changed", changes: facts });
    });
    person(async (askId) => {
      const { ask, before, beside, hash } = await detailOf(askId);
      expect(ask.rule).not.toBe("refused");
      expect(ask.question).toMatch(/ in Shopify\?$/);
      expect(ask.found).toEqual(
        expect.arrayContaining(["The order changed while this waited:"]),
      );
      expect(ask.found).toEqual(expect.arrayContaining(facts));
      expect(new Set(ask.found).size).toBe(ask.found.length);
      expect(beside).toBe(false);
      expect(before).toEqual([p.action]);
      expect(
        await s.answer(askId, { choice: "approve", proposalHash: hash }),
      ).toEqual({ ok: true });
    });
    const end = await caseFlow(s.workspaceId, s.caseId);
    if (failed.length) throw failed[0];
    expect(end).toBe("closed");
    expect(await s.look()).toMatchObject({ state: "closed", reply: p.reply });
    expect((await rows(s)).filter((row) => row.caseId === s.caseId)).toEqual([
      expect.objectContaining({ kind: p.action }),
    ]);
  });

  test("what is in the way on the order is no refusal, and stands beside the order", async () => {
    const order = plain();
    order.edited = true;
    const s = await store(order);
    const { id } = await s.in((tx) =>
      saveProposal(tx, s.caseId, label, "crew"),
    );
    const verdict = await s.in((tx) => gate(tx, s.caseId, id, new Date()));
    expect(verdict).toMatchObject({ result: "ask", rule: "real_shop" });
    await owner.query(
      "update shop_orders set hidden = true where workspace_id = $1",
      [s.workspaceId],
    );
    expect(
      await s.in((tx) => gate(tx, s.caseId, id, new Date())),
    ).toMatchObject({ result: "ask", rule: "real_shop" });
    const asked = await s.ask(label);
    const detail = await s.in((tx) => askDetail(tx, asked.id));
    expect(detail?.order?.inTheWay).toEqual([
      "Order 1007 was edited after it was placed.",
      "The order is no longer among those Shopify shows me.",
    ]);
    // Shepley itself still keeps away from it.
    const refund = await s.in((tx) =>
      saveProposal(tx, s.caseId, refundHat, "crew"),
    );
    expect(
      await s.in((tx) => gate(tx, s.caseId, refund.id, new Date())),
    ).toMatchObject({ result: "refuse" });
  });

  test("more store credit than the order comes to now is put again as a refusal, with money as money", async () => {
    const s = await store(plain());
    await s.in((tx) =>
      tx.update(cases).set({ replay: { turns: crew(credit) } }),
    );
    answers.push(
      async (askId) => {
        s.order.totalPriceSet = amount("3.00");
        await s.copy();
        await s.answer(askId, {
          choice: "change",
          proposal: plainReply,
          seenHash:
            (await s.in((tx) => askDetail(tx, askId)))?.proposal?.hash ?? "",
        });
      },
      async (askId) => s.answer(askId, { choice: "take_over" }),
    );
    expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
    const [, asked] = await s.in((tx) =>
      tx.select().from(asks).orderBy(asks.createdAt),
    );
    expect(asked).toMatchObject({ rule: "refused" });
    expect(asked.found.at(-1)).toBe(
      "At most $3.00 can be given, which is what the order cost.",
    );
  });

  test("a word without a reply is not taken", async () => {
    const s = await store();
    const asked = await s.ask(again);
    expect(
      await s.answer(asked.id, {
        choice: "change",
        proposal: { ...again, reply: " " },
        seenHash: asked.hash,
      }),
    ).toMatchObject({ why: "refused", problem: "Missing reply." });
  });

  test("once something else may be open, every later question of the case knows it", async () => {
    const s = await store();
    const first = await s.ask(again);
    const besideOf = async (id: string) =>
      (await s.in((tx) => askDetail(tx, id)))?.beside;
    expect(await besideOf(first.id)).toBe(false);
    await owner.query("update asks set rule = 'not_closed' where id = $1", [
      first.id,
    ]);
    expect(await besideOf((await s.askAgain(first)).id)).toBe(true);
    const other = await s.ask(again, await s.ticket());
    expect(await besideOf(other.id)).toBe(false);
  });

  test("what somebody chose instead may be done, though no other question is about it", async () => {
    const s = await store();
    const first = await s.ask(refundHat);
    await s.answer(first.id, {
      choice: "change",
      proposal: credit,
      seenHash: first.hash,
    });
    const [chosen] = await s.in((tx) =>
      tx.select().from(decisions).where(eq(decisions.askId, first.id)),
    );
    const next = await s.askAgain({
      ...first,
      proposalId: chosen.proposalId ?? "",
    });
    expect((await s.in((tx) => askDetail(tx, next.id)))?.before).toEqual([
      "store_credit",
    ]);
  });

  test("where the crew was told of a line, a person reads the item's name", async () => {
    const s = await store();
    const turns = crew({
      ...again,
      lines: [{ lineId: "100702", quantity: 3 }],
    });
    await s.in((tx) => tx.update(cases).set({ replay: { turns } }));
    answers.push((askId) => s.answer(askId, { choice: "take_over" }));
    await caseFlow(s.workspaceId, s.caseId);
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    expect(told?.entries.map((e) => e.text)).toContain(
      "The shop's system refused the draft: Wool hat has 2 left to settle, not 3. The rest was refunded or replaced before.",
    );
    const heard = await s.in((tx) => tx.select().from(caseEvents));
    expect(JSON.stringify(heard)).toContain("Line 100702 has 2 left to settle");
  });

  test("nor does a person read a name of ours for an action, or cents", async () => {
    const s = await store();
    expect(
      await s.in((tx) =>
        forPeople(tx, [
          "Amount must be between 1 and 300 cents for store_credit.",
          "Amount must be 12553 cents: cancelling refunds all of it.",
          "Amount must be between 1 and 0 cents for refund.",
          "Amount must be between 1 and 0 cents for cancel_order.",
          "Extra amountCents: return_label moves no money.",
          "Extra lines: store_credit takes no items.",
          "Missing orderNumber for return_label.",
          "The customer wrote: Amount must be 5 cents for store_credit",
        ]),
      ),
    ).toEqual([
      "The amount must be above zero and at most $3.00.",
      "The amount must be $125.53: cancelling refunds all of it.",
      "Nothing is left to refund.",
      "Nothing is left to refund.",
      "Extra amount: return label moves no money.",
      "Extra items: store credit takes no items.",
      "Missing order for return label.",
      "The customer wrote: Amount must be 5 cents for store_credit",
    ]);
  });

  test("a store of rupees is refused in paise, and a person reads rupees", async () => {
    const s = await store(inRupees(plain()), "INR");
    const problems: string[] = [];
    for (const p of [
      { ...credit, amountCents: 14887 },
      { ...credit, action: "cancel_order" as const, amountCents: 1 },
    ]) {
      const checked = await s.in((tx) => checkProposal(tx, s.caseId, p));
      if (!checked.ok) problems.push(checked.problem);
    }
    expect(problems[0]).toBe(
      "Amount must be between 1 and 14886 paise for store_credit.",
    );
    expect(
      await s.in((tx) =>
        forPeople(tx, [
          problems[0],
          "Amount must be 12553 paise: cancelling refunds all of it.",
          "Amount must be between 1 and 0 paise for refund.",
          // As it was written before.
          "Amount must be between 1 and 300 cents for store_credit.",
        ]),
      ),
    ).toEqual([
      "The amount must be above zero and at most ₹148.86.",
      "The amount must be ₹125.53: cancelling refunds all of it.",
      "Nothing is left to refund.",
      "The amount must be above zero and at most ₹3.00.",
    ]);
  });

  test("a claim without its row never closes the case", async () => {
    const s = await store();
    const asked = await s.approved(credit);
    await s.in((tx) =>
      tx.insert(executions).values({
        workspaceId: s.workspaceId,
        id: "exe_odd",
        proposalId: asked.proposalId,
        state: "pending",
      }),
    );
    await expect(s.send(asked)).rejects.toThrow("only closes with its row");
    await nothingWritten(s);
    expect((await s.look()).state).toBe("working");
  });

  test("a colleague reads that it was said to be done", async () => {
    const s = await store();
    const asked = await s.ask(refundHat);
    expect(
      await s.answer(asked.id, {
        choice: "change",
        proposal: credit,
        seenHash: asked.hash,
      }),
    ).toEqual({ ok: true });
    const yes = { choice: "approve", proposalHash: asked.hash } as const;
    expect(await s.answer(asked.id, yes)).toMatchObject({
      why: "answered",
      choice: "change",
      saidDone: true,
    });
    const detail = await s.in((tx) => askDetail(tx, asked.id));
    expect(detail?.saidDone).toBe(true);
    // A refund that was approved is told as before.
    const other = await s.approved(refundHat);
    expect((await s.in((tx) => askDetail(tx, other.id)))?.saidDone).toBe(false);
    expect(await s.answer(other.id, yes)).not.toHaveProperty("saidDone");
    expect([
      didWhat("change", true, true),
      didWhat("approve", true, true),
    ]).toEqual([
      "changed it and said it is done in Shopify",
      "said it is done in Shopify",
    ]);
  });
});

describe("what the shop knows of it afterwards", () => {
  /** Done on another ticket of the same customer. */
  async function doneBefore(p: Proposal) {
    const s = await store();
    // Asked before the other one is over.
    const other = await s.ticket();
    const waits = await s.ask({ ...again, reply: "Another hat." }, other);
    const refund = await s.ask(refundHat, await s.ticket());
    const asked = await s.approved(p);
    expect(await s.send(asked)).toBe("done");
    return { s, asked, waits, refund };
  }
  const detailOf = async (s: Store, askId: string) => {
    const found = await s.in((tx) => askDetail(tx, askId, true));
    if (!found) throw new Error("no such ask");
    return found;
  };

  test("a second replacement and a refund of the same item are noticed", async () => {
    const s = await store();
    const both = [{ lineId: "100702", quantity: 2 }];
    const waits = await s.ask({ ...again, lines: both }, await s.ticket());
    const refund = await s.ask(refundHat, await s.ticket());
    const asked = await s.approved({ ...again, lines: both });
    expect(await s.send(asked)).toBe("done");
    const gone = "2 more of Wool hat was refunded or replaced.";
    expect((await detailOf(s, waits.id)).changes).toEqual([gone]);
    expect(
      await s.answer(refund.id, {
        choice: "approve",
        proposalHash: refund.hash,
      }),
    ).toEqual({ ok: false, why: "facts_changed", changes: [gone] });
    expect(
      await s.answer(waits.id, {
        choice: "change",
        proposal: { ...refundHat, reply: "Once more." },
        seenHash: waits.hash,
      }),
    ).toMatchObject({ why: "facts_changed" });
    // Both hats were sent again twice: no less than none is left.
    await s.yes(waits);
    expect(await s.send(waits)).toBe("done");
    const next = await s.ask(refundHat, await s.ticket());
    await undrafted(next.id);
    const { orders } = await detailOf(s, next.id);
    expect(orders[0].lines.map((l) => [l.id, l.left])).toEqual([
      ["100701", 1],
      ["100702", 0],
    ]);
  });

  test("store credit counts on the order and for the day, and is no refund", async () => {
    const { s, waits } = await doneBefore(credit);
    expect(await s.in((tx) => storeCreditOf(tx, 1007))).toBe(500);
    expect((await detailOf(s, waits.id)).changes).toEqual([
      "$5.00 in store credit was given.",
    ]);
    await counts(s, 1, 500);
    await s.copy();
    expect((await s.look()).refundedInCopy).toBe(0);
    await counts(s, 1, 500);
  });

  test("a label counts on the order", async () => {
    const { s, waits } = await doneBefore(label);
    expect((await detailOf(s, waits.id)).changes).toEqual([
      "The number of return labels sent went from 0 to 1.",
    ]);
  });

  test.each([
    [credit, "Staff gave $5.00 in store credit in Shopify"],
    [again, "Staff sent a replacement for order 1007 in Shopify"],
    [label, "Staff sent a return label for order 1007 in Shopify"],
  ])("the history says who did it: %#", async (p, words) => {
    const s = await store();
    const asked = await s.approved(p);
    expect(await s.send(asked)).toBe("done");
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    const texts = told?.entries.map((e) => e.text) ?? [];
    expect(texts.at(-1)).toBe(words);
    expect(texts.at(-2)).toMatch(/ said it is done in Shopify$/);
    await owner.query(
      "update cases set blanked_at = now() where workspace_id = $1",
      [s.workspaceId],
    );
    const left = await s.in((tx) => whatIsLeft(tx, s.caseId, s.admin));
    expect(left?.done).toBe(words);
    expect(left).toMatchObject({ saidDone: true });
  });

  test("what Shepley did itself is told as before", async () => {
    const s = await store();
    const asked = await s.approved(refundHat);
    expect(await s.send(asked)).toBe("done");
    const told = await s.in((tx) => story(tx, s.caseId, s.admin));
    const texts = told?.entries.map((e) => e.text) ?? [];
    expect(texts.at(-1)).toBe("Refunded $23.33");
    expect(texts.at(-2)).toMatch(/ approved$/);
  });
});

describe("finishing a ticket oneself", () => {
  test("the form offers what the server takes, all that was bought, whatever became of the order", async () => {
    const s = await store();
    const asked = await s.ask(refundHat);
    await undrafted(asked.id);
    const form = async () => {
      const detail = await s.in((tx) => askDetail(tx, asked.id, true));
      if (!detail) throw new Error("no such ask");
      return detail;
    };
    const both = { "100702": 2 };
    /** What the form would send, and whether form and server agree on it. */
    const agree = async (
      action: Proposal["action"],
      typed: string | null,
      quantities: Record<string, number> = both,
    ) => {
      const { orders } = await form();
      const [{ facts }] = orders;
      const filled = {
        ...notFilled,
        ...{ action, order: 1007, facts, quantities, amount: typed },
        reply: "Here you are.",
      };
      const { proposal, problems } = read(filled, orders, "USD", true);
      const { ok } = await s.in((tx) =>
        checkProposal(tx, s.caseId, proposal, "waiting", true),
      );
      expect([action, typed, ok]).toEqual([
        action,
        typed,
        Object.keys(problems).length === 0,
      ]);
      return ok && proposal;
    };
    const all = async () => {
      expect(await agree("replacement", null)).toMatchObject({
        orderNumber: 1007,
        lines: [{ lineId: "100702", quantity: 2 }],
      });
      expect(await agree("return_label", null)).toBeTruthy();
      expect(await agree("replacement", null, {})).toBe(false);
      expect(await agree("store_credit", "148.86")).toBeTruthy();
      expect(await agree("store_credit", "148.87")).toBe(false);
      expect(await agree("store_credit", "0")).toBe(false);
    };
    await all();
    expect(await agree("refund", null)).toBeTruthy();
    // Both hats off the bill and sent again, with a parcel on its way.
    byStaff(s.order, "23.33");
    byStaff(s.order, "46.66");
    s.order.returnStatus = "IN_PROGRESS";
    Object.assign(s.order.fulfillments[0], {
      displayStatus: "IN_TRANSIT",
      deliveredAt: null,
    });
    await s.copy();
    await all();
    expect(await agree("refund", null)).toBe(false);
    await owner.query(
      "update shop_orders set hidden = true where workspace_id = $1",
      [s.workspaceId],
    );
    await all();
    const { orders, noOrder } = await form();
    // It is still said that Shopify shows none, for all that Shepley does.
    expect(noOrder).toMatch(/^Shopify shows no order of this customer/);
    for (const action of ["refund", "cancel_order"] as const)
      expect(possible(orders[0], action)).toBe(false);
  });
});

describe("what speaks against doing it", () => {
  const order = {
    number: 1007,
    totalCents: 14886,
    lines: [
      { id: "100701", name: "Tent", quantity: 1 },
      { id: "100702", name: "Wool hat", quantity: 2 },
    ],
    inTheWay: [] as string[],
    elsewhere: [] as string[],
    facts: {
      status: "delivered",
      refundedCents: 0,
      settled: {} as Record<string, number>,
      deliveredOn: null,
      storeCreditCents: 0,
      returnLabels: 0,
    },
  };
  const kinds = {
    store_credit: credit,
    replacement: again,
    return_label: label,
  };
  const told = (facts: Partial<typeof order.facts>, inTheWay: string[] = []) =>
    Object.fromEntries(
      Object.entries(kinds).map(([kind, p]) => [
        kind,
        warnings(
          p,
          { ...order, inTheWay, facts: { ...order.facts, ...facts } },
          "USD",
        ),
      ]),
    );
  const all = (words: string[]) => ({
    store_credit: words,
    replacement: words,
    return_label: words,
  });
  const none = all([]);

  test("each sentence once, where two lines of the order are of one item", () => {
    const two = {
      ...order,
      lines: order.lines.map((l) => ({ ...l, name: "Wool hat" })),
      facts: { ...order.facts, settled: { "100701": 1, "100702": 1 } },
    };
    expect(warnings(credit, two, "USD")).toEqual([
      "Refunded or sent again before: 1 of Wool hat.",
    ]);
  });

  test("nothing is said where nothing speaks for it", () => {
    expect(told({})).toEqual(none);
  });
  test("items that were settled, for each: those it is about, or all where it names none", () => {
    const words = "Refunded or sent again before: 1 of Wool hat.";
    expect(told({ settled: { "100702": 1 } })).toEqual(all([words]));
    // Another item of the order is no reason, but for what names none.
    const tent = "Refunded or sent again before: 1 of Tent.";
    expect(told({ settled: { "100701": 1 } })).toEqual({
      ...none,
      store_credit: [tent],
    });
    expect(told({ settled: { "100701": 1, "100702": 1 } })).toEqual({
      ...all([words]),
      store_credit: [tent, words],
    });
  });
  test("money, store credit and a label that were given, each for each", () => {
    const refunded = "$23.33 was refunded before.";
    const given = "$5.00 in store credit was given before.";
    const labelled = "A return label was made for this order before.";
    expect(told({ refundedCents: 2333 })).toEqual(all([refunded]));
    expect(told({ storeCreditCents: 500 })).toEqual(all([given]));
    expect(told({ returnLabels: 1 })).toEqual(all([labelled]));
    expect(
      told({ refundedCents: 2333, storeCreditCents: 500, returnLabels: 1 }),
    ).toEqual(all([refunded, given, labelled]));
  });
  test("a parcel that has not arrived, for a label", () => {
    for (const status of ["in_transit", "processing"])
      expect(told({ status })).toEqual({
        ...none,
        return_label: ["The order does not show as delivered."],
      });
  });
  test("a cancelled order, and what is in the way on it, for each", () => {
    expect(told({ status: "cancelled" })).toEqual(
      all(["The order was cancelled."]),
    );
    const words = ["A return is under way for order 1007."];
    expect(told({}, words)).toEqual(all(words));
  });

  /** Staff did this in Shopify for another ticket of the same customer. */
  const doneBefore = async (s: Store, p: Proposal) => {
    const asked = await s.yes(await s.ask(p, await s.ticket()));
    expect(await s.send(asked)).toBe("done");
  };
  test.each<[string, Proposal, (s: Store) => Promise<unknown>, string[]]>([
    [
      "a replacement after all of it was refunded as an amount",
      again,
      (s) => {
        s.order.displayFinancialStatus = "REFUNDED";
        s.order.totalRefundedSet = amount("148.86");
        s.order.refunds.push(
          refundAtShopify(
            900,
            "148.86",
            ["SUCCESS"],
            [],
          ) as Order["refunds"][number],
        );
        return s.copy();
      },
      ["$148.86 was refunded before."],
    ],
    [
      "a replacement after store credit",
      again,
      (s) => doneBefore(s, { ...credit, amountCents: 2333 }),
      ["$23.33 in store credit was given before."],
    ],
    [
      "store credit after the hat was sent again",
      credit,
      (s) => doneBefore(s, again),
      ["Refunded or sent again before: 1 of Wool hat."],
    ],
    ["a replacement after nothing", again, async () => {}, []],
    ["store credit after nothing", credit, async () => {}, []],
  ])("%s: with a draft, under Change and in the form", async (_, p, before, words) => {
    const s = await store();
    await before(s);
    const detailOf = async (askId: string) => {
      const detail = await s.in((tx) => askDetail(tx, askId, true));
      if (!detail) throw new Error("no such ask");
      return detail;
    };
    const drafted = await detailOf((await s.ask(p)).id);
    if (!drafted.proposal || !drafted.order) throw new Error("no draft");
    expect(warnings(drafted.proposal, drafted.order, "USD")).toEqual(words);

    // The draft was a label for the hat, and a person chooses this instead.
    const other = await detailOf((await s.ask(label)).id);
    if (!other.proposal || !other.order) throw new Error("no draft");
    const { action, lines, amountCents } = p;
    const changed = { ...other.proposal, action, lines, amountCents };
    expect(warnings(changed, other.order, "USD")).toEqual(words);

    const empty = await s.ask(label);
    await undrafted(empty.id);
    const { orders } = await detailOf(empty.id);
    const form = read(
      {
        ...notFilled,
        ...{ action, order: 1007, facts: orders[0].facts },
        quantities: { "100702": 1 },
        amount: amountCents ? "5" : null,
        reply: p.reply,
      },
      orders,
      "USD",
      true,
    );
    expect(form.problems).toEqual({});
    if (!form.order) throw new Error("no order");
    expect(warnings(form.proposal, form.order, "USD")).toEqual(words);
  });
});

describe("the words above the button", () => {
  const after = "Then press this. It closes the case and releases the reply.";
  test.each([
    [
      "store_credit",
      "$5.00",
      `Give $5.00 in store credit in Shopify first. ${after}`,
    ],
    ["replacement", "", `Send it again in Shopify first. ${after}`],
    ["return_label", "", `Make the return label in Shopify first. ${after}`],
  ] as const)("%s", (action, given, words) => {
    expect(firstInShopify(action, given, false)).toBe(words);
  });
  test("beside something that may be open, they promise no end of the case", () => {
    expect(firstInShopify("replacement", "", true, true)).toBe(
      "Send it again in Shopify first, if you haven't yet. Then press this. Once nothing else of the case is open, it closes the case and releases the reply.",
    );
  });
  test("asked again, they do not send anyone to do it twice", () => {
    expect(firstInShopify("replacement", "", true)).toBe(
      `Send it again in Shopify first, if you haven't yet. ${after}`,
    );
  });
});
