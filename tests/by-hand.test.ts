import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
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
import { checkProposal, type Proposal, saveProposal } from "@/shop/actions";
import { firstInShopify } from "@/shop/by-hand";
import { storeCreditOf } from "@/shop/queries";
import { crew } from "./helpers/crew";
import { owner } from "./helpers/db";
import type { Order, Store } from "./helpers/in-store";
import { amount, plain } from "./helpers/shopify";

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
    ).toEqual({ ok: true });
    const [mine] = await s.in((tx) =>
      tx.select().from(decisions).where(eq(decisions.askId, next.id)),
    );
    const chosen = { id: next.id, proposalId: mine.proposalId ?? "" };
    expect(await s.send(chosen)).toBe("refused");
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
      problem: "Amount must be between 1 and 14886 cents for store_credit.",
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
      problem: "Amount must be between 1 and 14886 cents for store_credit.",
    });
    expect((await s.look()).state).toBe("waiting");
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
  /** What takes the place of what was asked: it no longer fits at all. */
  const both = [{ lineId: "100702", quantity: 2 }];
  const never: [...(typeof each)[number], string][] = [
    [
      "a replacement whose items were refunded since",
      { ...again, lines: both },
      (order) => {
        byStaff(order, "23.33");
        byStaff(order, "46.66");
      },
      "Wool hat has 0 left to settle, not 2. The rest was refunded or replaced before.",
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
      "Not delivered, so there is nothing to send back.",
    ],
    [
      "store credit above what the order comes to now",
      credit,
      (order) => {
        order.totalPriceSet = amount("3.00");
      },
      "Amount must be between 1 and 300 cents for store_credit.",
    ],
  ];

  test.each([
    ...each,
    ...never,
  ])("%s: put again after a change, it is no refusal and can be said to be done", async (_, p, doIt, why = "") => {
    const s = await store(plain());
    await s.in((tx) => tx.update(cases).set({ replay: { turns: crew(p) } }));
    const detailOf = async (askId: string) => {
      const found = await s.in((tx) => askDetail(tx, askId, true));
      if (!found?.proposal) throw new Error("no such ask");
      return { ...found, hash: found.proposal.hash };
    };
    let facts: string[] = [];
    const open = [{ kind: "damage", what: "Is it damaged?" }];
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
      // A no to the next question must hold for what this one leaves open.
      await owner.query("update asks set open = $2 where id = $1", [
        askId,
        JSON.stringify(open),
      ]);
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
      const { ask, notTaken, before, hash } = await detailOf(askId);
      expect(ask.rule).not.toBe("refused");
      expect(ask.question).toMatch(/ in Shopify\?$/);
      expect(ask.found).toEqual(
        expect.arrayContaining(["The order changed while this waited:"]),
      );
      expect(ask.found).toEqual(expect.arrayContaining(facts));
      expect(new Set(ask.found).size).toBe(ask.found.length);
      if (why) expect(ask).toMatchObject({ open });
      if (why) expect(ask.found.at(-1)).toBe(why);
      expect(notTaken).toBeNull();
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

  test("what is in the way on the order is told with the first question already", async () => {
    const order = plain();
    order.edited = true;
    const s = await store(order);
    const { id } = await s.in((tx) =>
      saveProposal(tx, s.caseId, label, "crew"),
    );
    const verdict = await s.in((tx) => gate(tx, s.caseId, id, new Date()));
    expect(verdict).toMatchObject({
      result: "ask",
      found: ["Order 1007 was edited after it was placed."],
    });
    await owner.query(
      "update shop_orders set hidden = true where workspace_id = $1",
      [s.workspaceId],
    );
    expect(
      await s.in((tx) => gate(tx, s.caseId, id, new Date())),
    ).toMatchObject({
      result: "ask",
      found: [
        "Order 1007 was edited after it was placed.",
        "The order is no longer among those Shopify shows me.",
      ],
    });
    // Shepley itself still keeps away from it.
    const refund = await s.in((tx) =>
      saveProposal(tx, s.caseId, refundHat, "crew"),
    );
    expect(
      await s.in((tx) => gate(tx, s.caseId, refund.id, new Date())),
    ).toMatchObject({ result: "refuse" });
  });

  test("another reply to what was done passes as a yes does, and anything else must still fit", async () => {
    const s = await store(plain());
    const asked = await s.ask({ ...again, lines: both });
    byStaff(s.order, "23.33");
    byStaff(s.order, "46.66");
    await s.copy();
    const change = (proposal: Proposal) =>
      s.answer(asked.id, {
        choice: "change",
        proposal,
        seenHash: asked.hash,
      });
    const other = { ...again, lines: both, reply: "Two new hats." };
    // The name, where the crew reads the number of the line.
    expect(await change({ ...other, lines: hat })).toMatchObject({
      why: "refused",
      problem:
        "Wool hat has 0 left to settle, not 1. The rest was refunded or replaced before.",
    });
    expect(
      await s.in((tx) => checkProposal(tx, s.caseId, again, "waiting")),
    ).toMatchObject({
      problem:
        "Line 100702 has 0 left to settle, not 1. The rest was refunded or replaced before.",
    });
    expect(await change({ ...other, reply: " " })).toMatchObject({
      why: "refused",
      problem: "Missing reply.",
    });
    expect(await change(other)).toEqual({ ok: true });
  });

  test.each([
    ["an order that is not there", { ...credit, orderNumber: 4040 }],
    ["more than was paid", { ...credit, amountCents: 20000 }],
    [
      "more than was bought",
      { ...again, lines: [{ lineId: "100702", quantity: 3 }] },
    ],
  ])("after a run that broke off, a yes to %s is not taken", async (_, p) => {
    const s = await store();
    const asked = await s.ask(p);
    const rule = (name: string) =>
      owner.query("update asks set rule = $2 where id = $1", [asked.id, name]);
    await rule("broken");
    const detail = await s.in((tx) => askDetail(tx, asked.id));
    expect(detail?.notTaken).toEqual(expect.any(String));
    expect(
      await s.answer(asked.id, { choice: "approve", proposalHash: asked.hash }),
    ).toMatchObject({ why: "refused", problem: detail?.notTaken });
    expect((await s.look()).state).toBe("waiting");
  });

  test("what never fitted stays refused, also when it is put again", async () => {
    const s = await store(plain());
    const turns = crew({ ...again, lines: both });
    await s.in((tx) => tx.update(cases).set({ replay: { turns } }));
    const seen: string[] = [];
    answers.push(
      async (askId) => {
        // The hats were settled right before the gate looked.
        await owner.query("update asks set rule = 'refused' where id = $1", [
          askId,
        ]);
        byStaff(s.order, "23.33");
        byStaff(s.order, "46.66");
        await s.copy();
        const ask = await s.in((tx) => askDetail(tx, askId));
        const hash = ask?.proposal?.hash ?? "";
        seen.push(ask?.notTaken ?? "");
        seen.push(
          JSON.stringify(
            await s.answer(askId, { choice: "approve", proposalHash: hash }),
          ),
        );
      },
      async (askId) => {
        const ask = await s.in((tx) => askDetail(tx, askId));
        // Nobody could say that it was done, so nobody is asked if they have.
        seen.push(ask?.ask.rule ?? "", ...(ask?.before ?? []));
        seen.push(ask?.ask.found.at(-1) ?? "");
        await s.answer(askId, { choice: "take_over" });
      },
    );
    expect(await caseFlow(s.workspaceId, s.caseId)).toBe("taken_over");
    const why =
      "Wool hat has 0 left to settle, not 2. The rest was refunded or replaced before.";
    expect(seen).toEqual([
      why,
      JSON.stringify({ ok: false, why: "refused", problem: why }),
      "refused",
      why,
    ]);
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

  test("after a run that broke off, a label whose order went back on its way is taken", async () => {
    const s = await store(plain());
    const asked = await s.ask(label);
    await owner.query("update asks set rule = 'broken' where id = $1", [
      asked.id,
    ]);
    never[1][2](s.order);
    await s.copy();
    expect((await s.in((tx) => askDetail(tx, asked.id)))?.notTaken).toBeNull();
    await s.yes(asked);
  });

  test("after a run that broke off, what they did to the order is no reason against it", async () => {
    const s = await store();
    const asked = await s.ask({ ...again, lines: both });
    await owner.query("update asks set rule = 'broken' where id = $1", [
      asked.id,
    ]);
    byStaff(s.order, "23.33");
    byStaff(s.order, "46.66");
    s.order.returnStatus = "IN_PROGRESS";
    await s.copy();
    expect((await s.in((tx) => askDetail(tx, asked.id)))?.notTaken).toBeNull();
    await s.yes(asked);
    expect(await s.send(asked)).toBe("done");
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
    const left = "Wool hat has 0 left to settle, not 1.";
    for (const p of [again, refundHat])
      expect(
        await s.answer(waits.id, {
          choice: "change",
          proposal: { ...p, reply: "Once more." },
          seenHash: waits.hash,
        }),
        p.action,
      ).toMatchObject(
        p === again
          ? { why: "refused", problem: expect.stringContaining(left) }
          : { why: "facts_changed" },
      );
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
