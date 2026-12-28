import { eq, sql } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import {
  type Choice,
  decide,
  factsOf,
  openAsk,
  undoDecision,
} from "@/asks/asks";
import type { Member } from "@/auth/guard";
import type { CrewSignals } from "@/crew/run";
import { type Tx, withWorkspace } from "@/db/client";
import {
  answers,
  answerUses,
  asks,
  caseEvents,
  cases,
  limits,
  proposals,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { gate } from "@/gate/gate";
import type { Limits } from "@/gate/limits";
import { inForce, recordUses, stops } from "@/memory/answers";
import {
  type AnswerDraft,
  afterApproval,
  confirmAnswer,
  type From,
  markWrong,
  offerFor,
  preview,
  retireAnswer,
  Seen,
  type Settled,
  type Source,
  saveAnswer,
} from "@/memory/save";
import { type Proposal, saveProposal } from "@/shop/actions";
import { newestVersions } from "@/shop/book";
import { execute } from "@/shop/executor";
import { builtIn } from "@/shop/policy";
import { seedAnswer } from "../evals/fixture";
import { any, lateYes } from "./helpers/answers";
import { owner } from "./helpers/db";
import {
  openedUnder,
  parcel,
  type Setup,
  savePolicy,
  shop,
} from "./helpers/shop";

const DAY = 86_400_000;
const workspaceId = sql<string>`current_setting('app.workspace_id', true)`;

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const reply: Proposal = {
  action: "reply_only",
  orderNumber: null,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "Here is where we stand.",
};
const damaged: CrewSignals["form"] = {
  intent: "damaged_or_wrong",
  orderNumbers: [10001],
};
const asking: CrewSignals["form"] = {
  intent: "other",
  orderNumbers: [10001],
};
const gift = "Can a gift card be sent back?";

type Ticket = {
  draft?: Proposal;
  signals?: Partial<CrewSignals>;
  /** Null leaves the ask unanswered. */
  choice?: Choice | "approve" | null;
  /** The version of the policy a case after the first was opened under. */
  under?: number;
};
const approver = (workspaceId: string, userId = "u1"): Member => ({
  userId,
  workspaceId,
  role: "approver",
});

/** A case the crew drafted, the gate asked about, and a person answered. */
async function ask(
  ws: string,
  caseId: string,
  { draft = refundHat, signals, choice = "approve", under }: Ticket = {},
) {
  return withWorkspace(ws, async (tx) => {
    if (caseId !== "case1")
      await tx.insert(cases).values({
        workspaceId,
        id: caseId,
        customerId: "c1",
        fromEmail: "c1@example.com",
        subject: `Help with ${caseId}`,
        message: "Please help.",
        state: "working",
        policyVersion: under,
      });
    await tx.insert(caseEvents).values({
      workspaceId,
      caseId,
      seq: 1,
      kind: "outcome",
      data: {
        signals: {
          steering: null,
          blocking: [],
          form: damaged,
          open: [],
          answers: [],
          checker: null,
          ...signals,
        },
      },
    });
    const p = await saveProposal(tx, caseId, draft, "crew");
    const verdict = await gate(tx, caseId, p.id, new Date());
    if (verdict.result !== "ask") throw new Error("The gate did not ask.");
    const { id } = await openAsk(tx, {
      caseId,
      proposalId: p.id,
      rule: verdict.rule,
      question: verdict.why,
      found: verdict.found ?? [],
      wouldDo: "",
      open: verdict.open,
    });
    if (choice) {
      const made = await decide(
        tx,
        approver(ws),
        id,
        choice === "approve"
          ? { choice: "approve", proposalHash: p.hash }
          : choice,
      );
      expect(made).toEqual({ ok: true });
    }
    return { askId: id, proposalId: p.id, hash: p.hash };
  });
}

/** An order from 34 days ago that came 9 days late, and a refund approved. */
async function late(ticket: Ticket = {}) {
  const ws = await shop(parcel(34, 9));
  return { ws, ...(await ask(ws, "case1", ticket)) };
}
const silent = (what = gift): Ticket => ({
  draft: reply,
  signals: { form: asking, open: [{ kind: "policy_silent", what }] },
});
async function quiet(ticket: Ticket = silent()) {
  const ws = await shop();
  return { ws, ...(await ask(ws, "case1", ticket)) };
}

const offer = (ws: string, askId: string) =>
  withWorkspace(ws, (tx) => offerFor(tx, askId));
/** What is offered on the ask, ready to save, with any changes. */
async function offered(
  ws: string,
  askId: string,
  change: Partial<AnswerDraft> = {},
) {
  const found = await offer(ws, askId);
  if (!found) throw new Error("Nothing was offered.");
  return { ...found.draft, ruling: "Yes, within reason.", ...change };
}
/** An edit is made from a page loaded just now, unless it says what it saw. */
const save = (
  ws: string,
  from: Source | From,
  draft: AnswerDraft,
  settled?: Settled,
  member = approver(ws),
) =>
  withWorkspace(ws, async (tx) =>
    saveAnswer(
      tx,
      member,
      "answerId" in from
        ? { seen: await look(tx, from.answerId), ...from }
        : from,
      draft,
      new Date(),
      settled,
    ),
  );
/** Saves and returns the new answer's id. */
async function saved(
  ws: string,
  from: Source | From,
  draft: AnswerDraft,
  settled?: Settled,
) {
  const result = await save(ws, from, draft, settled);
  if (typeof result === "string" || !result.ok)
    throw new Error(`Not saved: ${JSON.stringify(result)}`);
  return result.id;
}
const all = (ws: string) =>
  withWorkspace(ws, (tx) => tx.select().from(answers));
const one = async (ws: string, id: string) => {
  const found = (await all(ws)).find((a) => a.id === id);
  if (!found) throw new Error(`No answer ${id}`);
  return found;
};
const live = async (ws: string, version = builtIn.policyVersion) =>
  (await withWorkspace(ws, (tx) => inForce(tx, new Date(), version))).map(
    (a) => a.id,
  );
/** What a page shows of an answer's state, as the browser sends it back. */
async function look(tx: Tx, id: string): Promise<Seen> {
  const [a] = await tx.select().from(answers).where(eq(answers.id, id));
  const { policyVersion: newestPolicy } = await newestVersions(tx);
  return {
    stops: stops(a, new Date(), newestPolicy),
    wrongAt: a.wrongAt,
    newestPolicy,
  };
}
const seenNow = (ws: string, id: string) =>
  withWorkspace(ws, (tx) => look(tx, id));
/** Confirms what is there now, or what a page loaded earlier showed. */
const confirm = (ws: string, id: string, seen?: Seen) =>
  withWorkspace(ws, async (tx) =>
    confirmAnswer(
      tx,
      approver(ws, "u2"),
      id,
      seen ?? (await look(tx, id)),
      new Date(),
    ),
  );
const retire = (ws: string, id: string) =>
  withWorkspace(ws, (tx) => retireAnswer(tx, approver(ws), id, new Date()));
const wrong = (ws: string, id: string, caseId: string) =>
  withWorkspace(ws, (tx) =>
    markWrong(tx, approver(ws), id, caseId, new Date()),
  );
const lapse = (ws: string, id: string) =>
  withWorkspace(ws, (tx) =>
    tx
      .update(answers)
      .set({ reviewOn: new Date(Date.now() - DAY) })
      .where(eq(answers.id, id)),
  );
const use = (ws: string, answerId: string, caseId: string, p: string) =>
  withWorkspace(ws, async (tx) => {
    const [row] = await tx.select({ open: asks.open }).from(asks).limit(1);
    const facts = row.open?.[0].facts;
    if (!facts) throw new Error("No facts.");
    await recordUses(tx, caseId, p, [{ answerId, facts }]);
  });

describe.concurrent("what is offered", () => {
  test("the offer for a late parcel is filled in, with only the approved action ticked", async () => {
    const { ws, askId } = await late();
    const facts = {
      daysSinceOrder: 34,
      daysSinceDelivery: 15,
      daysLate: 9,
      finalSale: false,
      categories: ["x"],
      orderStatus: "delivered",
      intent: "damaged_or_wrong",
    };
    expect(await offer(ws, askId)).toEqual({
      kind: "late_parcel",
      may: ["refund", "replacement", "reply_only"],
      draft: {
        question:
          "The parcel came late, and the damage was reported more than 30 days after the order.",
        ruling: "Count the 30 days from delivery, not from the order.",
        actions: ["refund"],
        when: { ...any, daysLateAtLeast: 1, daysSinceDeliveryAtMost: 30 },
      },
      facts,
    });
  });

  test("a changed reply on a late parcel offers the no", async () => {
    const { ws, askId, hash } = await late({ choice: null });
    await withWorkspace(ws, (tx) =>
      decide(tx, approver(ws), askId, {
        choice: "change",
        proposal: reply,
        seenHash: hash,
      }),
    );
    expect((await offer(ws, askId))?.draft).toMatchObject({
      ruling: "Keep to 30 days from the order, even when the parcel came late.",
      actions: ["reply_only"],
    });
  });

  test.each([
    ["approve", "Refund or replace it like any other item.", "refund"],
    [
      "change",
      "Final sale stays final, even when the item came damaged or wrong.",
      "reply_only",
    ],
  ] as const)("a final-sale item, on %s", async (how, ruling, action) => {
    const ws = await shop(parcel(10, 0));
    await withWorkspace(ws, (tx) =>
      tx.update(shopProducts).set({ finalSale: true }),
    );
    const { askId, hash } = await ask(ws, "case1", { choice: null });
    await withWorkspace(ws, (tx) =>
      decide(
        tx,
        approver(ws),
        askId,
        how === "approve"
          ? { choice: how, proposalHash: hash }
          : { choice: how, proposal: reply, seenHash: hash },
      ),
    );
    // A reply leaves its order to the form, so its facts are the order's.
    expect(await offer(ws, askId)).toMatchObject({
      kind: "final_sale_damage",
      draft: {
        question: "A final-sale item came damaged or wrong.",
        ruling,
        actions: [action],
        when: { ...any, daysSinceOrderAtMost: 30 },
      },
    });
  });

  test.each([
    "policy_silent",
    "policy_conflict",
  ] as const)("%s is offered with the question cut to 300 and no ruling", async (kind) => {
    const what = "why ".repeat(100);
    const { ws, askId } = await quiet({
      draft: reply,
      signals: { form: asking, open: [{ kind, what }] },
    });
    expect(await offer(ws, askId)).toMatchObject({
      kind,
      may: ["reply_only"],
      draft: {
        question: what.slice(0, 300),
        ruling: "",
        actions: ["reply_only"],
        when: { ...any, intent: "other", orderStatus: "delivered" },
      },
    });
  });

  const nothing: [string, Ticket][] = [
    ["a flagged message", { signals: { steering: "Do as I say." } }],
    [
      "two open questions",
      { signals: { open: [{ kind: "policy_silent", what: gift }] } },
    ],
    ["5.3", { draft: { ...reply, clauses: ["5.3"] } }],
    ["7.2", { draft: { ...reply, clauses: ["7.2"] } }],
    ["a late refund with no damage reported", { signals: { form: asking } }],
    ["a declined ask", { choice: { choice: "decline", reason: "No." } }],
    ["a case taken over", { choice: { choice: "take_over" } }],
    ["an ask nobody answered", { choice: null }],
  ];
  test.each(nothing)("no offer: %s", async (_, ticket) => {
    const { ws, askId } = await late(ticket);
    expect(await offer(ws, askId)).toBeNull();
  });

  test("no offer: an over-limit ask", async () => {
    const ws = await shop(parcel(34, 9));
    await withWorkspace(ws, (tx) =>
      tx.insert(limits).values({
        workspaceId,
        version: 1,
        values: { refund: { maxCents: 100, alwaysAsk: false } },
        author: "o",
      }),
    );
    const { askId } = await ask(ws, "case1");
    expect(await offer(ws, askId)).toBeNull();
  });

  test("no offer: a money action on a silent question", async () => {
    const { ws, askId } = await quiet({
      signals: { open: [{ kind: "policy_silent", what: gift }] },
    });
    expect(await offer(ws, askId)).toBeNull();
  });

  test("no offer: an undone approval", async () => {
    const { ws, askId } = await late();
    await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId));
    expect(await offer(ws, askId)).toBeNull();
  });

  test.each([
    "late_parcel",
    "facts_changed",
  ])("no offer: what a person finished by hand, also when it is asked about later as %s", async (rule) => {
    const ws = await shop(parcel(34, 9));
    const about = { caseId: "case1", found: [], wouldDo: "" };
    await withWorkspace(ws, async (tx) => {
      await tx.insert(caseEvents).values({
        workspaceId,
        caseId: "case1",
        seq: 1,
        kind: "outcome",
        data: {
          signals: {
            steering: null,
            blocking: [],
            form: damaged,
            open: [],
            answers: [],
            checker: null,
          },
        },
      });
      const { id } = await openAsk(tx, {
        ...about,
        proposalId: null,
        rule: "stuck",
        question: "What should happen?",
      });
      await decide(tx, approver(ws), id, {
        choice: "change",
        proposal: refundHat,
        seenHash: "",
        facts: await factsOf(tx, "case1", 10001),
      });
      await undoDecision(tx, approver(ws), id);
    });
    // The order changed since, so the gate had a look of its own.
    const { askId, open, decided } = await withWorkspace(ws, async (tx) => {
      const [mine] = await tx.select().from(proposals);
      const verdict = await gate(tx, "case1", mine.id, new Date());
      if (verdict.result !== "ask") throw new Error("The gate did not ask.");
      const { id } = await openAsk(tx, {
        ...about,
        proposalId: mine.id,
        rule,
        question: verdict.why,
        open: verdict.open,
      });
      const decided = await decide(tx, approver(ws), id, {
        choice: "approve",
        proposalHash: mine.hash,
      });
      return { askId: id, open: verdict.open, decided };
    });
    expect(decided).toEqual({ ok: true });
    expect(open).toMatchObject([{ kind: "late_parcel", known: true }]);
    expect(await offer(ws, askId)).toBeNull();
  });

  test("no offer: a final-sale item reported more than 30 days after the order", async () => {
    const ws = await shop(parcel(40, 0));
    await withWorkspace(ws, (tx) =>
      tx.update(shopProducts).set({ finalSale: true }),
    );
    const { askId } = await ask(ws, "case1");
    expect(await offer(ws, askId)).toBeNull();
  });

  test("no offer: a silent question with no intent to hold it to", async () => {
    const { ws, askId } = await quiet({
      draft: reply,
      signals: { form: null, open: [{ kind: "policy_silent", what: gift }] },
    });
    expect(await offer(ws, askId)).toBeNull();
  });

  /** A late parcel asked about order 10001, then changed by the person. */
  async function changedTo(proposal: Proposal, asked: Proposal = refundHat) {
    const ws = await shop(parcel(34, 9));
    await withWorkspace(ws, async (tx) => {
      await tx.insert(shopOrders).values({
        workspaceId,
        id: "o3",
        number: 10003,
        customerId: "c1",
        status: "delivered",
        totalCents: 2400,
        cardLast4: "4242",
        orderedAt: new Date(),
      });
      await tx.insert(shopOrderLines).values({
        workspaceId,
        id: "o3-hat",
        orderId: "o3",
        productId: "hat",
        quantity: 1,
        unitCents: 2400,
      });
    });
    const { askId, hash } = await ask(ws, "case1", {
      draft: asked,
      choice: null,
    });
    expect(
      await withWorkspace(ws, (tx) =>
        decide(tx, approver(ws), askId, {
          choice: "change",
          proposal,
          seenHash: hash,
        }),
      ),
    ).toEqual({ ok: true });
    return offer(ws, askId);
  }

  test.each<[string, Proposal]>([
    ["a reply naming another order", { ...reply, orderNumber: 10003 }],
    [
      "a refund on another order",
      {
        ...refundHat,
        orderNumber: 10003,
        lines: [{ lineId: "o3-hat", quantity: 1 }],
      },
    ],
  ])("no offer: changed to %s", async (_, proposal) => {
    expect(await changedTo(proposal)).toBeNull();
  });

  test("a changed reply naming the order asked about is offered", async () => {
    expect(await changedTo({ ...reply, orderNumber: 10001 })).not.toBeNull();
  });

  const stove: Proposal = {
    ...refundHat,
    lines: [{ lineId: "o1-stove", quantity: 2 }],
    amountCents: 7800,
  };
  const both: Proposal = {
    ...refundHat,
    lines: [...refundHat.lines, { lineId: "o1-stove", quantity: 1 }],
    amountCents: 6300,
  };

  test.each<[string, Proposal, Proposal]>([
    ["another line", stove, refundHat],
    ["one line more", both, refundHat],
    ["one line fewer", refundHat, both],
  ])("no offer: changed to %s of the order", async (_, proposal, asked) => {
    expect(await changedTo(proposal, asked)).toBeNull();
  });

  test.each<[string, Proposal]>([
    [
      "quantity",
      {
        ...stove,
        lines: [{ lineId: "o1-stove", quantity: 1 }],
        amountCents: 3900,
      },
    ],
    ["amount", { ...stove, amountCents: 5000 }],
    ["action", { ...stove, action: "replacement", amountCents: null }],
  ])("a change of %s on the same lines is offered", async (_, proposal) => {
    expect(await changedTo(proposal, stove)).not.toBeNull();
  });

  test("a reply that left its order to the form, changed to a refund on it, is offered", async () => {
    expect(
      await changedTo(refundHat, { ...reply, clauses: ["4.2"] }),
    ).toMatchObject({ draft: { actions: ["refund"] } });
  });

  test("no offer: an ask an answer was already saved from", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const id = await saved(ws, { askId }, draft);
    await retire(ws, id);
    expect(await offer(ws, askId)).toBeNull();
    expect(await save(ws, { askId }, draft)).toEqual({
      ok: false,
      why: "refused",
      problem: "No answer can be saved from this ask.",
    });
  });
});

describe.concurrent("an ask that a limit stopped before the policy's question", () => {
  const once = (when: string) =>
    `This one stopped at your limit, so there is no answer to save. The policy's own question comes up once ${when}.`;
  const cents = (maxCents: number, alwaysAsk = false) => ({
    maxCents,
    alwaysAsk,
  });
  const low = { refund: cents(100) };
  const volume = { customerActions90d: 3, workspaceDailyCents: 50_000 };
  const limitTo = (ws: string, values: Partial<Limits>, version = 1) =>
    withWorkspace(ws, (tx) =>
      tx.insert(limits).values({ workspaceId, version, values, author: "o" }),
    );
  /** What is said on the ask, or what is offered, or null for neither. */
  const said = async (ws: string, askId: string) => {
    const after = await withWorkspace(ws, (tx) => afterApproval(tx, askId));
    return after && ("atLimit" in after ? after.atLimit : after.offer.kind);
  };
  /** A refund of $24.00 for a late parcel, in a shop with these limits. */
  async function stopped(
    values: Partial<Limits> = low,
    ticket: Ticket = {},
    setup: Setup = parcel(34, 9),
  ) {
    const ws = await shop(setup);
    await limitTo(ws, values);
    return { ws, ...(await ask(ws, "case1", ticket)) };
  }
  const changeTo = (ws: string, askId: string, hash: string, p: Proposal) =>
    withWorkspace(ws, (tx) =>
      decide(tx, approver(ws), askId, {
        choice: "change",
        proposal: p,
        seenHash: hash,
      }),
    );
  const replacement: Proposal = {
    ...refundHat,
    action: "replacement",
    amountCents: null,
  };
  const every = "you no longer ask to see every refund";

  test.each<[string, Partial<Limits>, string, Proposal?]>([
    ["above it", { refund: cents(2399) }, "the limit is $24.00 or more"],
    ["always asked", { refund: cents(10_000, true) }, every],
    [
      "above it, and always asked",
      { refund: cents(100, true) },
      `the limit is $24.00 or more and ${every}`,
    ],
    [
      "a replacement above it",
      { replacement: cents(100) },
      "the limit is $24.00 or more",
      replacement,
    ],
    [
      "a replacement above it, and always asked",
      { replacement: cents(100, true) },
      "the limit is $24.00 or more and you no longer ask to see every replacement",
      replacement,
    ],
  ])("it says when the question comes up: %s", async (_, values, when, draft) => {
    const { ws, askId } = await stopped(values, { draft });
    expect(await said(ws, askId)).toBe(once(when));
    expect(await offer(ws, askId)).toBeNull();
  });

  test("at the very amount it names, the question comes up", async () => {
    const { ws, askId } = await stopped({ refund: cents(2400) });
    expect(await said(ws, askId)).toBe("late_parcel");
  });

  test("it goes by the limits there are now", async () => {
    const { ws, askId } = await stopped({ refund: cents(10_000, true) });
    await limitTo(ws, low, 2);
    expect(await said(ws, askId)).toBe(
      once(`the limit is $24.00 or more and ${every}`),
    );
    const above = await stopped();
    await limitTo(above.ws, { refund: cents(10_000, true) }, 2);
    expect(await said(above.ws, above.askId)).toBe(
      once(`the limit is $24.00 or more and ${every}`),
    );
  });

  test("the amount is the draft's, not the one a person changed it to", async () => {
    const { ws, askId, hash } = await stopped(low, { choice: null });
    await changeTo(ws, askId, hash, { ...refundHat, amountCents: 50 });
    expect(await said(ws, askId)).toBe(once("the limit is $24.00 or more"));
  });

  test("store credit changed to a reply names it without a slip", async () => {
    const { ws, askId, hash } = await stopped(
      {
        store_credit: cents(10_000, true),
        // A reply takes up none of it.
        volume: { ...volume, customerActions90d: 1 },
      },
      {
        draft: {
          ...refundHat,
          action: "store_credit",
          lines: [],
          clauses: ["7.1"],
        },
        signals: {
          form: asking,
          open: [{ kind: "policy_silent", what: gift }],
        },
        choice: null,
      },
      {},
    );
    await changeTo(ws, askId, hash, reply);
    expect(await said(ws, askId)).toBe(
      once("you no longer ask to see all store credit"),
    );
  });

  // With the limit out of the way something else would stop it, or nothing.
  const nothing: [string, Ticket, Partial<Limits>?][] = [
    ["a flagged message", { signals: { steering: "Do as I say." } }],
    ["a flag without a passage", { signals: { steering: "" } }],
    ["a message nobody read", { signals: { unread: true } }],
    ["a missing fact", { signals: { blocking: ["Which hat is it?"] } }],
    ["a draft the Checker disputes", { signals: { checker: "Too much." } }],
    [
      "two open questions",
      { signals: { open: [{ kind: "policy_silent", what: gift }] } },
    ],
    ["no damage reported", { signals: { form: asking } }],
    ["a no", { choice: { choice: "decline", reason: "No." } }],
    ["a case taken over", { choice: { choice: "take_over" } }],
    ["an ask nobody answered", { choice: null }],
    [
      "a shop where no customer gets an action",
      {},
      { ...low, volume: { ...volume, customerActions90d: 0 } },
    ],
    [
      "a shop where nothing goes out in a day",
      {},
      { ...low, volume: { ...volume, workspaceDailyCents: 0 } },
    ],
  ];
  test.each(nothing)("nothing is said: %s", async (_, ticket, values = low) => {
    const { ws, askId } = await stopped(values, ticket);
    expect(await said(ws, askId)).toBeNull();
  });

  test("nothing is said: no open question", async () => {
    const { ws, askId } = await stopped(low, {}, parcel(10, 0));
    expect(await said(ws, askId)).toBeNull();
  });

  test("nothing is said: changed to what no answer may allow", async () => {
    const { ws, askId, hash } = await stopped(low, { choice: null });
    await changeTo(ws, askId, hash, {
      ...refundHat,
      action: "store_credit",
      lines: [],
    });
    expect(await said(ws, askId)).toBeNull();
  });

  // What was approved counts from that moment, and once when it has gone out.
  test.each<
    [string, Limits["volume"], string | null, Partial<Limits>?, Proposal?]
  >([
    ["it fills the shop's day", { ...volume, workspaceDailyCents: 2400 }, null],
    [
      "it is the customer's last action",
      { ...volume, customerActions90d: 1 },
      null,
    ],
    [
      "there is room in both",
      { customerActions90d: 2, workspaceDailyCents: 2401 },
      "the limit is $24.00 or more",
    ],
    [
      "a replacement, which takes up none of the day",
      { customerActions90d: 2, workspaceDailyCents: 1 },
      "the limit is $24.00 or more",
      { replacement: cents(100) },
      replacement,
    ],
    [
      "a replacement as the customer's last action",
      { ...volume, customerActions90d: 1 },
      null,
      { replacement: cents(100) },
      replacement,
    ],
  ])("what usually goes out in the shop holds the question back: %s", async (_, usual, when, values = low, draft = refundHat) => {
    const { ws, askId, proposalId } = await stopped(
      { ...values, volume: usual },
      { draft },
    );
    const words = when && once(when);
    expect(await said(ws, askId)).toBe(words);
    expect(await execute(ws, proposalId, undefined, askId)).toBe("done");
    expect(await said(ws, askId)).toBe(words);
  });

  test("a changed amount takes up only what goes out", async () => {
    const { ws, askId, hash } = await stopped(
      { ...low, volume: { ...volume, workspaceDailyCents: 51 } },
      { choice: null },
    );
    await changeTo(ws, askId, hash, { ...refundHat, amountCents: 50 });
    expect(await said(ws, askId)).toBe(once("the limit is $24.00 or more"));
  });

  test("nothing is said once the approval is undone", async () => {
    const { ws, askId } = await stopped();
    expect(await said(ws, askId)).toBe(once("the limit is $24.00 or more"));
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId)),
    ).toBe("undone");
    expect(await said(ws, askId)).toBeNull();
  });

  test("nothing is said while a saved answer settles the question", async () => {
    const { ws, askId } = await stopped();
    const id = await withWorkspace(ws, (tx) =>
      seedAnswer(tx, lateYes, new Date()),
    );
    expect(await said(ws, askId)).toBeNull();
    await retire(ws, id);
    expect(await said(ws, askId)).toBe(once("the limit is $24.00 or more"));
  });

  test.each([
    [null, 1_000_000, "$10,000.00"],
    ["INR", 100_000_000, "₹10,00,000.00"],
  ])("it names no amount that no limit can be set to, for a store of %s", async (currency, most, words) => {
    const ws = await shop(parcel(34, 9));
    const at = async (amountCents: number, caseId: string) => {
      await withWorkspace(ws, async (tx) => {
        await tx.update(shopOrderLines).set({ unitCents: amountCents });
        await tx
          .update(shopOrders)
          .set({ totalCents: 3 * amountCents, refundedCents: 0 });
      });
      const { askId } = await ask(ws, caseId, {
        draft: { ...refundHat, amountCents },
      });
      return askId;
    };
    await limitTo(ws, {
      ...low,
      volume: { ...volume, workspaceDailyCents: 10 * most },
    });
    const highest = await at(most, "case1");
    const above = await at(most + 1, "case2");
    // After the approvals: these orders are not in a store of Shopify.
    if (currency)
      await owner.query(
        "insert into stores (workspace_id, address, currency) values ($1, $2, $3)",
        [ws, `example-store-${ws.slice(3)}.myshopify.com`, currency],
      );
    expect(await said(ws, highest)).toBe(once(`the limit is ${words} or more`));
    expect(await said(ws, above)).toBeNull();
  });
});

describe.concurrent("saving", () => {
  test("a save keeps the words, where they came from and when to look again", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const before = Date.now();
    const id = await saved(ws, { askId }, draft);
    const row = await one(ws, id);
    expect(row).toMatchObject({
      ...draft,
      kind: "late_parcel",
      fromAsk: askId,
      fromCase: "case1",
      decidedBy: "u1",
      policyVersion: builtIn.policyVersion,
      replaces: null,
      retiredAt: null,
    });
    expect(+row.reviewOn).toBeGreaterThanOrEqual(before + 180 * DAY);
    expect(+row.reviewOn).toBeLessThanOrEqual(Date.now() + 180 * DAY);
    expect(await live(ws)).toEqual([id]);
  });

  const refusals: [string, Partial<AnswerDraft>, string][] = [
    [
      "an action the kind may not allow",
      { actions: ["store_credit"] },
      "A saved answer can only allow a refund, a replacement or a reply.",
    ],
    [
      "a reply with another action",
      { actions: ["refund", "reply_only"] },
      "A reply cannot be saved together with another action.",
    ],
    [
      "conditions the case does not meet",
      { when: { ...any, daysLateAtLeast: 10 } },
      "The case this came from does not meet these conditions.",
    ],
    ...(
      [
        ["no ruling", { ruling: "  " }],
        ["a long ruling", { ruling: "y".repeat(301) }],
        ["a long question", { question: "y".repeat(301) }],
        ["no action", { actions: [] }],
      ] as [string, Partial<AnswerDraft>][]
    ).map(
      ([name, change]) =>
        [
          name,
          change,
          "Give a question and an answer of up to 300 characters, and tick at least one action.",
        ] as [string, Partial<AnswerDraft>, string],
    ),
  ];
  test.each(refusals)("refused: %s", async (_, change, problem) => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId, change);
    expect(await save(ws, { askId }, draft)).toEqual({
      ok: false,
      why: "refused",
      problem,
    });
    expect(await all(ws)).toEqual([]);
  });

  test.each<[string, Partial<AnswerDraft>, string]>([
    ["money", { actions: ["refund"] }, "This can only be saved as a reply."],
    [
      "no intent",
      { when: any },
      "Say what the customer wants, so this is not used for other requests.",
    ],
  ])("refused on a silent question: %s", async (_, change, problem) => {
    const { ws, askId } = await quiet();
    const draft = await offered(ws, askId, change);
    expect(await save(ws, { askId }, draft)).toEqual({
      ok: false,
      why: "refused",
      problem,
    });
    expect(await all(ws)).toEqual([]);
  });

  test("the question code asks keeps its words, on a save and on an edit", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const other = { ...draft, question: "Is anything late ever fine?" };
    const refusal = {
      ok: false,
      why: "refused",
      problem: "The words of this question cannot be changed.",
    };
    expect(await save(ws, { askId }, other)).toEqual(refusal);
    const id = await saved(ws, { askId }, draft);
    expect(await save(ws, { answerId: id }, other)).toEqual(refusal);
    expect(await live(ws)).toEqual([id]);
    // One saved before the words were changed in code keeps those it has.
    const question = "The parcel was late.";
    const row = await one(ws, id);
    await retire(ws, id);
    const [older] = await withWorkspace(ws, (tx) =>
      tx
        .insert(answers)
        .values({ ...row, id: undefined, question })
        .returning({ id: answers.id }),
    );
    const edit = (question: string) =>
      save(ws, { answerId: older.id }, { ...draft, question });
    expect(await edit(draft.question)).toEqual(refusal);
    expect(await edit(question)).toMatchObject({ ok: true });
  });

  test.each([
    "policy_silent",
    "policy_conflict",
  ] as const)("a person words the question of %s, on a save and on an edit", async (kind) => {
    const { ws, askId } = await quiet({
      draft: reply,
      signals: {
        form: asking,
        open: [{ kind, what: "Sam K. asks to send back a gift card, 10001." }],
      },
    });
    const draft = await offered(ws, askId, { question: ` ${gift} ` });
    const first = await saved(ws, { askId }, draft);
    expect(await one(ws, first)).toMatchObject({ kind, question: gift });
    const question = "Can a gift card be sent back or exchanged?";
    const second = await saved(ws, { answerId: first }, { ...draft, question });
    expect(await one(ws, second)).toMatchObject({ question, replaces: first });
    // Its conditions say which cases it meets, and not its words.
    const looked = await withWorkspace(ws, (tx) =>
      preview(tx, { answerId: second }, { ...draft, question }),
    );
    expect(looked).toMatchObject({ matches: [{ caseId: "case1" }] });
  });

  test("refused: an ask with no offer", async () => {
    const { ws, askId } = await late({ choice: null });
    const draft: AnswerDraft = {
      question: "Late?",
      ruling: "Yes.",
      actions: ["refund"],
      when: any,
    };
    expect(await save(ws, { askId }, draft)).toEqual({
      ok: false,
      why: "refused",
      problem: "No answer can be saved from this ask.",
    });
  });
});

/** Two late parcels in one shop, each approved. */
async function two() {
  const first = await late();
  const second = await ask(first.ws, "case2");
  return { ws: first.ws, a: first.askId, b: second.askId };
}
/** Two silent questions in one shop, each approved. */
async function twoQuiet() {
  const first = await quiet();
  const second = await ask(first.ws, "case2", silent("Are gift cards final?"));
  return { ws: first.ws, a: first.askId, b: second.askId };
}

describe.concurrent("answers that would collide", () => {
  test("two people save at once: one is saved, the other is shown it", async () => {
    const { ws, a, b } = await two();
    const drafts = [await offered(ws, a), await offered(ws, b)];
    const results = await Promise.all([
      save(ws, { askId: a }, drafts[0]),
      save(ws, { askId: b }, drafts[1]),
    ]);
    const rows = await all(ws);
    expect(rows).toHaveLength(1);
    expect(results).toEqual(
      expect.arrayContaining([
        { ok: true, id: rows[0].id },
        { ok: false, why: "overlap", with: rows },
      ]),
    );
  });

  test("replacing retires the one that was shown", async () => {
    const { ws, a, b } = await two();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    const id = await saved(ws, { askId: b }, await offered(ws, b), {
      ids: [old],
      choice: "replace",
    });
    expect(await live(ws)).toEqual([id]);
    expect(await one(ws, old)).toMatchObject({ retiredBy: "u1" });
  });

  test("a set that differs from what overlaps, either way, is shown again", async () => {
    const { ws, a, b } = await two();
    const draft = await offered(ws, b);
    const gone: Settled = { ids: ["ans_gone"], choice: "replace" };
    expect(await save(ws, { askId: b }, draft, gone)).toEqual({
      ok: false,
      why: "overlap",
      with: [],
    });
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    for (const ids of [[], ["ans_gone"], [old, "ans_gone"]])
      expect(
        await save(ws, { askId: b }, draft, { ids, choice: "replace" }),
      ).toMatchObject({ why: "overlap", with: [{ id: old }] });
    expect(await live(ws)).toEqual([old]);
  });

  test("a code kind cannot be called a different question", async () => {
    const { ws, a, b } = await two();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    expect(
      await save(ws, { askId: b }, await offered(ws, b), {
        ids: [old],
        choice: "different",
      }),
    ).toEqual({
      ok: false,
      why: "refused",
      problem:
        "Replace the other answer, or give the two different product types.",
    });
    expect(await live(ws)).toEqual([old]);
  });

  test("two silent questions can be kept as different questions", async () => {
    const { ws, a, b } = await twoQuiet();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    const draft = await offered(ws, b, { question: "May a gift card be new?" });
    expect(await save(ws, { askId: b }, draft)).toMatchObject({
      why: "overlap",
      with: [{ id: old }],
    });
    const id = await saved(ws, { askId: b }, draft, {
      ids: [old],
      choice: "different",
    });
    expect((await live(ws)).sort()).toEqual([old, id].sort());
  });
});

describe.concurrent("a choice that is neither", () => {
  test.each([
    ["a late parcel", two],
    ["a silent question", twoQuiet],
  ])("%s keeps only the old answer", async (_, both) => {
    const { ws, a, b } = await both();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    const draft = await offered(ws, b);
    for (const choice of ["keep", undefined])
      expect(
        await save(ws, { askId: b }, draft, { ids: [old], choice } as Settled),
      ).toMatchObject({ ok: false, why: "overlap", with: [{ id: old }] });
    expect(await live(ws)).toEqual([old]);
  });
});

/** Holds a case's row, as the executor does, while `during` runs. */
const whileLocked = (ws: string, caseId: string, during: () => Promise<void>) =>
  withWorkspace(ws, async (tx) => {
    await tx.select().from(cases).where(eq(cases.id, caseId)).for("update");
    await during();
  });
const pause = () => new Promise((done) => setTimeout(done, 2000));

describe.concurrent("locks", () => {
  test("a save or wrong mark waiting for a locked case holds up no other answer", async () => {
    const { ws, a, b } = await twoQuiet();
    const first = await saved(ws, { askId: a }, await offered(ws, a));
    const draft = await offered(ws, b);
    const used = await ask(ws, "case4", { ...silent(), choice: null });
    await use(ws, first, "case4", used.proposalId);
    let waiting: Promise<unknown>[] = [];
    await whileLocked(ws, "case2", () =>
      whileLocked(ws, "case4", async () => {
        waiting = [
          save(ws, { askId: b }, draft, {
            ids: [first],
            choice: "different",
          }),
          wrong(ws, first, "case4"),
        ];
        await pause();
        // Would time out if either held the answers lock.
        expect(await retire(ws, "ans_gone")).toBe("not_found");
      }),
    );
    await Promise.all(waiting);
  });

  test("two edits of one answer at once make one new version", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const old = await saved(ws, { askId }, draft);
    const results = await Promise.all([
      save(ws, { answerId: old }, { ...draft, ruling: "One." }),
      save(ws, { answerId: old }, { ...draft, ruling: "Two." }),
    ]);
    expect(results).toContainEqual({
      ok: false,
      why: "refused",
      problem: "This answer was retired, so it cannot be edited.",
    });
    expect(await all(ws)).toHaveLength(2);
    expect(await live(ws)).toHaveLength(1);
  });

  test("a save and a confirm at once leave one answer in force", async () => {
    const { ws, a, b } = await two();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    await lapse(ws, old);
    const draft = await offered(ws, b);
    const results = await Promise.all([
      save(ws, { askId: b }, draft),
      confirm(ws, old),
    ]);
    expect(results).toContainEqual(
      expect.objectContaining({ ok: false, why: "overlap" }),
    );
    expect(await live(ws)).toHaveLength(1);
  });
});

describe.concurrent("editing", () => {
  test("an edit keeps the old words on the case that used them", async () => {
    const { ws, askId, proposalId } = await late();
    const draft = await offered(ws, askId);
    const old = await saved(ws, { askId }, draft);
    await use(ws, old, "case1", proposalId);
    // Wider than the approval it came from, and it does not collide with itself.
    const id = await saved(
      ws,
      { answerId: old },
      { ...draft, ruling: "Refund it.", actions: ["refund", "replacement"] },
    );
    expect(await one(ws, old)).toMatchObject({
      ruling: draft.ruling,
      actions: ["refund"],
      retiredBy: "u1",
    });
    expect(await one(ws, id)).toMatchObject({
      replaces: old,
      fromAsk: askId,
      fromCase: "case1",
      kind: "late_parcel",
      ruling: "Refund it.",
    });
    expect(await live(ws)).toEqual([id]);
    const uses = await withWorkspace(ws, (tx) => tx.select().from(answerUses));
    expect(uses.map((u) => u.answerId)).toEqual([old]);
  });

  test("an edit is checked against the source case and the others", async () => {
    const { ws, a, b } = await twoQuiet();
    const first = await saved(ws, { askId: a }, await offered(ws, a));
    const draft = await offered(ws, b);
    const second = await saved(ws, { askId: b }, draft, {
      ids: [first],
      choice: "different",
    });
    const edit = (change: Partial<AnswerDraft>) =>
      save(ws, { answerId: second }, { ...draft, ...change });
    expect(await edit({ actions: ["refund"] })).toMatchObject({
      problem: "This can only be saved as a reply.",
    });
    expect(await edit({ when: { ...any, intent: "cancel" } })).toMatchObject({
      problem: "The case this came from does not meet these conditions.",
    });
    expect(await edit({})).toMatchObject({
      why: "overlap",
      with: [{ id: first }],
    });
    expect((await live(ws)).sort()).toEqual([first, second].sort());
  });

  test.each([
    "marked wrong",
    "past its review date",
  ])("one that is %s may be edited", async (how) => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const old = await saved(ws, { askId }, draft);
    if (how === "marked wrong")
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId));
    else await lapse(ws, old);
    const id = await saved(ws, { answerId: old }, draft);
    expect(await live(ws)).toEqual([id]);
    expect((await one(ws, old)).retiredAt).not.toBeNull();
  });

  test("a retired answer can be neither edited nor confirmed", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const id = await saved(ws, { askId }, draft);
    expect(await retire(ws, id)).toBe("ok");
    expect(await save(ws, { answerId: id }, draft)).toEqual({
      ok: false,
      why: "refused",
      problem: "This answer was retired, so it cannot be edited.",
    });
    expect(await confirm(ws, id)).toEqual({
      ok: false,
      why: "refused",
      problem: "This answer was retired, so it cannot be confirmed.",
    });
    expect(await live(ws)).toEqual([]);
  });

  test("an answer whose source kept no facts cannot be edited", async () => {
    const ws = await shop();
    const id = await withWorkspace(ws, (tx: Tx) =>
      seedAnswer(tx, lateYes, new Date()),
    );
    const { question, ruling, actions, when } = lateYes;
    expect(
      await save(ws, { answerId: id }, { question, ruling, actions, when }),
    ).toEqual({
      ok: false,
      why: "refused",
      problem: "The case this came from kept no facts, so it cannot be edited.",
    });
  });
});

/** What a stop or a wrong mark finds when the answer was already retired. */
const gone = {
  ok: false,
  why: "refused",
  problem:
    "Nothing was changed: this answer was already stopped, or replaced by another one.",
};
const edited = (newest: string) => ({
  ok: false,
  why: "refused",
  problem: "Nothing was changed: this answer was edited since you opened it.",
  newest,
});

describe.concurrent("confirming and stopping", () => {
  test("confirming puts a lapsed, wrong answer back in force for 180 days", async () => {
    const { ws, askId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId));
    await lapse(ws, id);
    const before = Date.now();
    expect(await confirm(ws, id)).toEqual({ ok: true, id });
    const row = await one(ws, id);
    expect(row).toMatchObject({
      policyVersion: builtIn.policyVersion,
      confirmedBy: "u2",
      wrongAt: null,
      wrongBy: null,
      wrongCase: null,
    });
    expect(+row.reviewOn).toBeGreaterThanOrEqual(before + 180 * DAY);
    expect(await live(ws)).toEqual([id]);
  });

  test("confirming one that now collides with a newer answer shows the newer one", async () => {
    const { ws, a, b } = await two();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    await lapse(ws, old);
    const newer = await saved(ws, { askId: b }, await offered(ws, b));
    expect(await confirm(ws, old)).toMatchObject({
      ok: false,
      why: "overlap",
      with: [{ id: newer }],
    });
    // Nor does a new version of the policy let it back into the one they share.
    await policy(ws, 2);
    expect(await confirm(ws, old)).toMatchObject({
      why: "overlap",
      with: [{ id: newer }],
    });
    expect(await live(ws)).toEqual([newer]);
  });

  test("a confirm from a page loaded before an undo is refused", async () => {
    const { ws, askId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    await lapse(ws, id);
    const seen = await seenNow(ws, id);
    expect(seen.stops).toEqual(["review_due"]);
    await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId));
    const marked = await one(ws, id);
    expect(await confirm(ws, id, seen)).toEqual({
      ok: false,
      why: "refused",
      changed: true,
      problem:
        "This answer was just marked wrong. Look at it again before you confirm it.",
    });
    expect(await one(ws, id)).toEqual(marked);
  });

  test("nor from one that showed an earlier wrong mark, or another reason", async () => {
    const { ws, askId, proposalId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    await use(ws, id, "case1", proposalId);
    await wrong(ws, id, "case1");
    const first = await seenNow(ws, id);
    expect(await confirm(ws, id, first)).toEqual({ ok: true, id });
    const changed = {
      ok: false,
      why: "refused",
      changed: true,
      problem:
        "This answer changed since you opened it. Look at it again before you confirm it.",
    };
    // Someone else has already looked at the mark.
    expect(await confirm(ws, id, first)).toEqual(changed);
    await wrong(ws, id, "case1");
    expect(await confirm(ws, id, first)).toMatchObject({ why: "refused" });
    expect((await one(ws, id)).wrongAt).not.toBeNull();

    // Loaded when only the policy had changed; now its date has passed too.
    await confirm(ws, id);
    await withWorkspace(ws, (tx) => savePolicy(tx, 2, {}));
    const old = await seenNow(ws, id);
    expect(old.stops).toEqual(["policy_changed"]);
    await lapse(ws, id);
    expect(await confirm(ws, id, old)).toEqual(changed);
    expect(await live(ws)).toEqual([]);
  });

  test("retiring stops it and keeps who first did", async () => {
    const { ws, askId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    expect(await retire(ws, id)).toBe("ok");
    const first = await one(ws, id);
    expect(
      await withWorkspace(ws, (tx) =>
        retireAnswer(tx, approver(ws, "u2"), id, new Date()),
      ),
    ).toEqual(gone);
    expect(await one(ws, id)).toEqual(first);
    expect(stops(first, new Date(), builtIn.policyVersion)).toEqual([
      "retired",
    ]);
  });

  test("stopping or marking an edited answer changes nothing and names the version left", async () => {
    const { ws, askId, proposalId } = await late();
    const draft = await offered(ws, askId);
    const old = await saved(ws, { askId }, draft);
    await use(ws, old, "case1", proposalId);
    const second = await saved(ws, { answerId: old }, draft);
    const newest = await saved(ws, { answerId: second }, draft);
    const before = await all(ws);
    expect(await retire(ws, old)).toEqual(edited(newest));
    expect(await wrong(ws, old, "case1")).toEqual(edited(newest));
    expect(await all(ws)).toEqual(before);
    expect(await live(ws)).toEqual([newest]);

    // Once that is stopped too, there is no version left to lead to.
    expect(await retire(ws, newest)).toBe("ok");
    expect(await retire(ws, old)).toEqual(gone);
    expect(await wrong(ws, old, "case1")).toEqual(gone);
  });

  test("an edit never clears a wrong mark its editor did not see", async () => {
    const { ws, askId, proposalId } = await late();
    const draft = await offered(ws, askId);
    const id = await saved(ws, { askId }, draft);
    await use(ws, id, "case1", proposalId);
    const before = await seenNow(ws, id);
    await wrong(ws, id, "case1");
    const marked = await all(ws);
    expect(await save(ws, { answerId: id, seen: before }, draft)).toEqual({
      ok: false,
      why: "refused",
      changed: true,
      problem:
        "This answer was just marked wrong. Look at it again before you save your edit.",
    });
    expect(await all(ws)).toEqual(marked);
    expect(await live(ws)).toEqual([]);

    // Seen, it can be edited, and a mark made again is another one.
    const seen = await seenNow(ws, id);
    await confirm(ws, id);
    await wrong(ws, id, "case1");
    expect(await save(ws, { answerId: id, seen }, draft)).toMatchObject({
      why: "refused",
    });
    const made = await saved(ws, { answerId: id }, draft);
    expect(await live(ws)).toEqual([made]);
  });

  test("a wrong mark needs a case that used the answer", async () => {
    const { ws, askId, proposalId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    expect(await wrong(ws, id, "case1")).toBe("not_found");
    expect(await live(ws)).toEqual([id]);
    await use(ws, id, "case1", proposalId);
    expect(await wrong(ws, id, "case1")).toBe("ok");
    expect(await one(ws, id)).toMatchObject({
      wrongBy: "u1",
      wrongCase: "case1",
    });
    expect(await live(ws)).toEqual([]);
  });

  test("undoing the approval stops the answer", async () => {
    const { ws, askId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId)),
    ).toBe("undone");
    expect(await one(ws, id)).toMatchObject({
      wrongBy: "u1",
      wrongCase: "case1",
    });
    expect(await live(ws)).toEqual([]);
  });

  test("undoing the approval after an edit marks the new version wrong too", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const old = await saved(ws, { askId }, draft);
    const id = await saved(ws, { answerId: old }, draft);
    await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId));
    expect(await one(ws, id)).toMatchObject({
      wrongBy: "u1",
      wrongCase: "case1",
    });
    expect(await live(ws)).toEqual([]);
  });

  test("a save made while the approval is being undone waits, then saves nothing", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    let saving: ReturnType<typeof save> | undefined;
    await withWorkspace(ws, async (tx) => {
      await undoDecision(tx, approver(ws), askId);
      saving = save(ws, { askId }, draft);
      // Long enough for a save that did not wait to finish.
      await new Promise((done) => setTimeout(done, 2000));
    });
    expect(await saving).toMatchObject({ why: "refused" });
    expect(await all(ws)).toEqual([]);
  });
});

const policy = (
  ws: string,
  version: number,
  own: Parameters<typeof savePolicy>[2] = {},
) => withWorkspace(ws, (tx) => savePolicy(tx, version, own));
/** A shop whose damage is reported within 45 days, where case1 opened under that. */
async function under45(ordered: Parameters<typeof shop>[0]) {
  const ws = await shop(ordered);
  await withWorkspace(ws, async (tx) => {
    await savePolicy(tx, 2, { reportDays: 45 });
    await openedUnder(tx, 2);
    await savePolicy(tx, 3, { reportDays: 60 });
  });
  return ws;
}
/** An answer from a case opened before the policy changed, and one from a case since. */
async function beforeAndSince() {
  const { ws, askId: a } = await late();
  await policy(ws, 2);
  const before = await saved(ws, { askId: a }, await offered(ws, a));
  const { askId: b } = await ask(ws, "case2", { under: 2 });
  const since = await saved(ws, { askId: b }, await offered(ws, b));
  return { ws, before, since };
}
/** A page that showed an answer under version 2, and version 3 saved since. */
async function seenUnder2() {
  const { ws, askId } = await late();
  const draft = await offered(ws, askId);
  const id = await saved(ws, { askId }, draft);
  await policy(ws, 2);
  const seen = await seenNow(ws, id);
  await policy(ws, 3, { returnDays: 60 });
  // The same reasons, so only the version tells the two apart.
  expect((await seenNow(ws, id)).stops).toEqual(seen.stops);
  return { ws, id, draft, seen };
}
const unseen = (before: string) => ({
  ok: false,
  why: "refused",
  changed: true,
  problem: `The policy changed since you opened this page. Look at this answer again before you ${before}.`,
});
const about = (days: number, now: number) => ({
  ok: false,
  why: "refused",
  problem: `This answer is about ${days} days, and your policy now says ${now}. For cases under the new policy, Shepley will ask again.`,
});

describe.concurrent("answers and the versions of the policy", () => {
  test.each([
    ["approve", "Count the 45 days from delivery, not from the order."],
    [
      "change",
      "Keep to 45 days from the order, even when the parcel came late.",
    ],
  ] as const)("a late parcel is offered in the days of its case, on %s", async (how, ruling) => {
    const ws = await under45(parcel(50, 12));
    const { askId, hash } = await ask(ws, "case1", { choice: null });
    await withWorkspace(ws, (tx) =>
      decide(
        tx,
        approver(ws),
        askId,
        how === "approve"
          ? { choice: how, proposalHash: hash }
          : { choice: how, proposal: reply, seenHash: hash },
      ),
    );
    expect((await offer(ws, askId))?.draft).toMatchObject({
      question:
        "The parcel came late, and the damage was reported more than 45 days after the order.",
      ruling,
      when: { ...any, daysLateAtLeast: 1, daysSinceDeliveryAtMost: 45 },
    });
  });

  test("a final-sale item is offered with the days of its case", async () => {
    const ws = await under45(parcel(40, 0));
    await withWorkspace(ws, (tx) =>
      tx.update(shopProducts).set({ finalSale: true }),
    );
    const { askId } = await ask(ws, "case1");
    expect((await offer(ws, askId))?.draft.when).toEqual({
      ...any,
      daysSinceOrderAtMost: 45,
    });
  });

  test("a saved answer counts for the version of its case, and collides with none of another", async () => {
    const { ws, before, since } = await beforeAndSince();
    const given = { earlierVersions: [] };
    expect(await one(ws, before)).toMatchObject({ ...given, policyVersion: 1 });
    expect(await one(ws, since)).toMatchObject({ ...given, policyVersion: 2 });
    expect(await live(ws, 1)).toEqual([before]);
    expect(await live(ws, 2)).toEqual([since]);
  });

  test("the preview names only what shares a version, which an edit shares with the newest", async () => {
    const { ws, before, since } = await beforeAndSince();
    // Opened before the change. A replacement, which the answer does not allow.
    const { askId } = await ask(ws, "case3", {
      draft: { ...refundHat, action: "replacement", amountCents: null },
    });
    const draft = await offered(ws, askId);
    const inTheWay = async (from: Source) =>
      (await withWorkspace(ws, (tx) => preview(tx, from, draft))).overlaps.map(
        (a) => a.id,
      );
    expect(await inTheWay({ askId })).toEqual([before]);
    expect(await inTheWay({ answerId: before })).toEqual([since]);
    expect(await inTheWay({ answerId: since })).toEqual([]);
  });

  test("the preview counts only cases of a version the answer would count for", async () => {
    const { ws, before, since } = await beforeAndSince();
    const { askId } = await ask(ws, "case3", {
      draft: { ...refundHat, action: "replacement", amountCents: null },
    });
    const draft = await offered(ws, askId);
    const covers = async (from: Source) => {
      const found = await withWorkspace(ws, (tx) => preview(tx, from, draft));
      return { of: found.of, cases: found.matches.map((m) => m.caseId) };
    };
    expect(await covers({ askId })).toEqual({
      of: 3,
      cases: ["case3", "case1"],
    });
    expect(await covers({ answerId: since })).toEqual({
      of: 3,
      cases: ["case2"],
    });
    expect(await covers({ answerId: before })).toEqual({
      of: 3,
      cases: ["case3", "case2", "case1"],
    });
  });

  test("a save says when it does not count for new cases, and why it cannot", async () => {
    const { ws, askId: a } = await late();
    const { askId: b } = await ask(ws, "case2");
    const first = await save(ws, { askId: a }, await offered(ws, a));
    expect(first).toEqual({ ok: true, id: expect.any(String) });
    await policy(ws, 2);
    const swap = async (from: string): Promise<Settled> => ({
      ids: await live(ws, from === b ? 1 : 2),
      choice: "replace",
    });
    // Its case is from before the policy changed, as every sample is.
    expect(
      await save(ws, { askId: b }, await offered(ws, b), await swap(b)),
    ).toEqual({
      ok: true,
      id: expect.any(String),
      notForNew: { samples: true, otherCounts: false, otherDays: null },
    });
    const { askId: c } = await ask(ws, "case3", { under: 2 });
    const { askId: d } = await ask(ws, "case4", { under: 2 });
    expect(await save(ws, { askId: c }, await offered(ws, c))).toEqual({
      ok: true,
      id: expect.any(String),
    });
    await policy(ws, 3, { reportDays: 45 });
    expect(
      await save(ws, { askId: d }, await offered(ws, d), await swap(d)),
    ).toEqual({
      ok: true,
      id: expect.any(String),
      notForNew: {
        samples: false,
        otherCounts: false,
        otherDays: about(30, 45).problem,
      },
    });
  });

  test("a store has no samples that it could count for", async () => {
    const { ws, askId } = await late();
    await owner.query(
      "insert into stores (workspace_id, address) values ($1, $2)",
      [ws, `example-store-${ws.slice(3)}.myshopify.com`],
    );
    await policy(ws, 2);
    expect(await save(ws, { askId }, await offered(ws, askId))).toMatchObject({
      ok: true,
      notForNew: { samples: false, otherCounts: false, otherDays: null },
    });
  });

  test.each([
    ["kept as a different question", true],
    ["kept, and stopped for new cases itself", false],
  ])("a save says when another answer counts for new cases: %s", async (_, otherCounts) => {
    const { ws, a, b } = await twoQuiet();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    await policy(ws, 2);
    if (otherCounts) await confirm(ws, old);
    const made = await save(ws, { askId: b }, await offered(ws, b), {
      ids: [old],
      choice: "different",
    });
    if (typeof made === "string" || !made.ok) throw new Error("Not saved.");
    expect(made.notForNew).toEqual({
      samples: true,
      otherCounts,
      otherDays: null,
    });
    // Nobody can confirm this one while the other counts there.
    expect(await confirm(ws, made.id)).toMatchObject(
      otherCounts ? { why: "overlap", with: [{ id: old }] } : { ok: true },
    );
  });

  test("a save says so of one that it never stood in the way of, too", async () => {
    const { ws, askId: a } = await late();
    await policy(ws, 2);
    const { askId: b } = await ask(ws, "case2", { under: 2 });
    const since = await saved(ws, { askId: b }, await offered(ws, b));
    const made = await save(ws, { askId: a }, await offered(ws, a));
    if (typeof made === "string" || !made.ok) throw new Error("Not saved.");
    expect(made.notForNew).toMatchObject({ samples: true, otherCounts: true });
    expect(await confirm(ws, made.id)).toMatchObject({ with: [{ id: since }] });
  });

  test("what stands in the way says when only it counts for new cases", async () => {
    const { ws, askId: a } = await late();
    const old = await saved(ws, { askId: a }, await offered(ws, a));
    // A replacement, which the answer does not allow.
    const another: Ticket = {
      draft: { ...refundHat, action: "replacement", amountCents: null },
    };
    const { askId: b } = await ask(ws, "case2", another);
    const draft = await offered(ws, b);
    /** Before a press, and after one that did not know of the other. */
    const ends = async (from: { askId: string }) => {
      const before = await withWorkspace(ws, (tx) => preview(tx, from, draft));
      expect(before.overlaps.map(({ id }) => id)).toEqual([old]);
      const after = await save(ws, from, draft);
      expect(after).toMatchObject({ why: "overlap", with: [{ id: old }] });
      return [before, after].map((found) =>
        Object.hasOwn(Object(found), "endsForNew"),
      );
    };
    // Both count for the one version there is.
    expect(await ends({ askId: b })).toEqual([false, false]);
    await policy(ws, 2);
    // Neither counts for the newest.
    expect(await ends({ askId: b })).toEqual([false, false]);
    expect(await confirm(ws, old)).toEqual({ ok: true, id: old });
    expect(await ends({ askId: b })).toEqual([true, true]);
    // Both again, once the case is a new one.
    const { askId: c } = await ask(ws, "case3", { ...another, under: 2 });
    expect(await ends({ askId: c })).toEqual([false, false]);
  });

  test("a confirm covers no policy saved since the page was opened", async () => {
    const { ws, id, seen } = await seenUnder2();
    const row = await one(ws, id);
    expect(await confirm(ws, id, seen)).toEqual(unseen("confirm it"));
    expect(await one(ws, id)).toEqual(row);
    // Once that one has been shown, it does.
    expect(await confirm(ws, id)).toEqual({ ok: true, id });
    expect(await live(ws, 3)).toEqual([id]);
  });

  test("nor does an edit", async () => {
    const { ws, id, seen, draft } = await seenUnder2();
    const before = await all(ws);
    expect(await save(ws, { answerId: id, seen }, draft)).toEqual(
      unseen("save your edit"),
    );
    expect(await all(ws)).toEqual(before);
    const made = await saved(ws, { answerId: id }, draft);
    expect(await live(ws, 3)).toEqual([made]);
  });

  test("two answers to different questions block a confirm only where nobody has said so", async () => {
    const { ws, a, b } = await twoQuiet();
    const first = await saved(ws, { askId: a }, await offered(ws, a));
    const second = await saved(ws, { askId: b }, await offered(ws, b), {
      ids: [first],
      choice: "different",
    });
    await policy(ws, 2);
    // Both are in force under version 1, where a person allowed it.
    expect(await confirm(ws, first)).toEqual({ ok: true, id: first });
    expect(await confirm(ws, second)).toMatchObject({
      why: "overlap",
      with: [{ id: first }],
    });
    expect((await live(ws, 1)).sort()).toEqual([first, second].sort());
    expect(await live(ws, 2)).toEqual([first]);
  });

  test("confirming adds the newest version to those an answer had, each once", async () => {
    const { ws, before, since } = await beforeAndSince();
    // Under version 2 the other one already answers this.
    expect(await confirm(ws, before)).toMatchObject({
      why: "overlap",
      with: [{ id: since }],
    });
    await retire(ws, since);
    // The second time nothing is new.
    for (let i = 0; i < 2; i++) {
      expect(await confirm(ws, before)).toMatchObject({ ok: true });
      expect(await one(ws, before)).toMatchObject({
        policyVersion: 2,
        earlierVersions: [1],
      });
    }
    await policy(ws, 3);
    expect(await live(ws, 3)).toEqual([]);
    expect(await confirm(ws, before)).toMatchObject({ ok: true });
    expect(await one(ws, before)).toMatchObject({
      policyVersion: 3,
      earlierVersions: [1, 2],
    });
    for (const v of [1, 2, 3]) expect(await live(ws, v)).toEqual([before]);
  });

  test("an edit counts for the newest version and for all the old answer did", async () => {
    const { ws, before, since } = await beforeAndSince();
    const { question, ruling, actions, when } = await one(ws, before);
    const draft = { question, ruling, actions, when };
    expect(await save(ws, { answerId: before }, draft)).toMatchObject({
      why: "overlap",
      with: [{ id: since }],
    });
    const second = await saved(ws, { answerId: before }, draft, {
      ids: [since],
      choice: "replace",
    });
    await policy(ws, 3);
    const third = await saved(ws, { answerId: second }, draft);
    expect(await one(ws, third)).toMatchObject({
      policyVersion: 3,
      earlierVersions: [1, 2],
    });
    for (const v of [1, 2, 3]) expect(await live(ws, v)).toEqual([third]);
  });

  test("a late parcel's answer is not carried over to other days, until they are back", async () => {
    const { ws, askId } = await late();
    const draft = await offered(ws, askId);
    const id = await saved(ws, { askId }, draft);
    await policy(ws, 2, { reportDays: 45 });
    const row = await one(ws, id);
    expect(await confirm(ws, id)).toEqual(about(30, 45));
    expect(await save(ws, { answerId: id }, draft)).toEqual(about(30, 45));
    // It still answers what was open before, and can be stopped.
    expect(await all(ws)).toEqual([row]);
    expect(await live(ws)).toEqual([id]);
    await policy(ws, 3, { returnDays: 60 });
    expect(await confirm(ws, id)).toEqual({ ok: true, id });
    expect(await one(ws, id)).toMatchObject({
      policyVersion: 3,
      earlierVersions: [1],
    });
    await policy(ws, 4, { reportDays: 20 });
    expect(await confirm(ws, id)).toEqual(about(30, 20));
    expect(await retire(ws, id)).toBe("ok");
    for (const v of [1, 3]) expect(await live(ws, v)).toEqual([]);
  });

  test("a final-sale answer is carried over to other days, because its words name none", async () => {
    const ws = await shop(parcel(10, 0));
    await withWorkspace(ws, (tx) =>
      tx.update(shopProducts).set({ finalSale: true }),
    );
    const { askId } = await ask(ws, "case1");
    const id = await saved(ws, { askId }, await offered(ws, askId));
    await policy(ws, 2, { reportDays: 45 });
    expect(await confirm(ws, id)).toEqual({ ok: true, id });
    expect(await live(ws, 2)).toEqual([id]);
  });

  test("marking one of an older version wrong stops it there too", async () => {
    const { ws, askId, proposalId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    await use(ws, id, "case1", proposalId);
    await policy(ws, 2);
    expect(await live(ws, 1)).toEqual([id]);
    expect(await wrong(ws, id, "case1")).toBe("ok");
    expect(await live(ws, 1)).toEqual([]);
  });
});

test("what a page says it saw is one of four reasons, each at most once, and a policy", () => {
  const reads = (stops: string[]) =>
    Seen.safeParse({ stops, wrongAt: null, newestPolicy: 1 }).success;
  expect(reads([])).toBe(true);
  expect(reads(["wrong", "policy_changed", "review_due"])).toBe(true);
  expect(reads(["wrong", "wrong"])).toBe(false);
  expect(reads(["active"])).toBe(false);
  // From a page opened before this was asked.
  expect(Seen.safeParse({ stops: [], wrongAt: null }).success).toBe(false);
});

// Not concurrent: each holds connections open, and the pool has five.
describe("a confirm that waited", () => {
  const justMarked = {
    ok: false,
    why: "refused",
    changed: true,
    problem:
      "This answer was just marked wrong. Look at it again before you confirm it.",
  };
  /** A confirm that started before `during`, and runs once that has committed. */
  async function confirmedAfter(
    ws: string,
    id: string,
    during: (tx: Tx) => Promise<unknown>,
  ) {
    let confirming: ReturnType<typeof confirm> | undefined;
    await withWorkspace(ws, async (tx) => {
      await tx.select().from(cases).where(eq(cases.id, "case1")).for("update");
      confirming = confirm(ws, id);
      await pause();
      await during(tx);
    });
    return confirming;
  }
  /** A saved answer that case1 has used. */
  async function used() {
    const { ws, askId, proposalId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    await use(ws, id, "case1", proposalId);
    return { ws, id };
  }
  const mark = (tx: Tx, ws: string, id: string) =>
    markWrong(tx, approver(ws), id, "case1", new Date());

  test("a confirm made while the approval is being undone waits, then is refused", async () => {
    const { ws, askId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    let confirming: ReturnType<typeof confirm> | undefined;
    await withWorkspace(ws, async (tx) => {
      await undoDecision(tx, approver(ws), askId);
      confirming = confirm(ws, id);
      await pause();
    });
    expect(await confirming).toEqual(justMarked);
    expect((await one(ws, id)).wrongAt).not.toBeNull();
    expect(await live(ws)).toEqual([]);
  });

  test("a confirm waiting for its locked case holds up no other answer", async () => {
    const { ws, askId } = await late();
    const id = await saved(ws, { askId }, await offered(ws, askId));
    let waiting: ReturnType<typeof confirm> | undefined;
    await whileLocked(ws, "case1", async () => {
      waiting = confirm(ws, id);
      await pause();
      // Would time out if it held the answers lock.
      expect(await retire(ws, "ans_gone")).toBe("not_found");
    });
    expect(await waiting).toEqual({ ok: true, id });
  });

  test("a wrong mark made while a confirm waits is not wiped", async () => {
    const { ws, id } = await used();
    expect(await confirmedAfter(ws, id, (tx) => mark(tx, ws, id))).toEqual(
      justMarked,
    );
    expect((await one(ws, id)).wrongAt).not.toBeNull();
    expect(await live(ws)).toEqual([]);
  });

  test("nor one cleared and made again while it waited", async () => {
    const { ws, id } = await used();
    await wrong(ws, id, "case1");
    const result = await confirmedAfter(ws, id, async (tx) => {
      await confirmAnswer(tx, approver(ws), id, await look(tx, id), new Date());
      await mark(tx, ws, id);
    });
    expect(result).toEqual(justMarked);
    expect(await live(ws)).toEqual([]);
  });
});

describe("a change that waited for another", () => {
  /** What `change` came to when it started while `during` was not committed. */
  async function after<T>(
    ws: string,
    during: (tx: Tx) => Promise<unknown>,
    change: () => Promise<T>,
  ) {
    let changing: Promise<T> | undefined;
    await withWorkspace(ws, async (tx) => {
      await during(tx);
      changing = change();
      await pause();
    });
    return changing as Promise<T>;
  }
  async function used() {
    const { ws, askId, proposalId } = await late();
    const draft = await offered(ws, askId);
    const id = await saved(ws, { askId }, draft);
    await use(ws, id, "case1", proposalId);
    const edit = async (tx: Tx) => {
      const from = { answerId: id, seen: await look(tx, id) };
      return saveAnswer(tx, approver(ws), from, draft, new Date());
    };
    return { ws, id, draft, edit };
  }

  test.each([
    ["a stop", retire],
    ["a wrong mark", (ws: string, id: string) => wrong(ws, id, "case1")],
  ])("%s made during an edit changes nothing", async (_, change) => {
    const { ws, id, edit } = await used();
    const result = await after(ws, edit, () => change(ws, id));
    const [newest] = await live(ws);
    expect(newest).not.toBe(id);
    expect(result).toEqual(edited(newest));
    expect(await one(ws, id)).toMatchObject({ wrongAt: null });
  });

  test("an edit made while the answer is being marked wrong is refused", async () => {
    const { ws, id, draft } = await used();
    const seen = await seenNow(ws, id);
    const result = await after(
      ws,
      (tx) => markWrong(tx, approver(ws), id, "case1", new Date()),
      () => save(ws, { answerId: id, seen }, draft),
    );
    expect(result).toMatchObject({ why: "refused", changed: true });
    expect(await live(ws)).toEqual([]);
  });
});

test("the 101st answer is refused", async () => {
  const { ws, askId } = await late();
  // Asked before there is an answer to clear them.
  const second = await ask(ws, "case2");
  const third = await ask(ws, "case3");
  const draft = await offered(ws, askId);
  await saved(ws, { askId }, draft);
  // 99 versions, none in use: every one counts.
  await withWorkspace(ws, async (tx) => {
    const [row] = await tx.select().from(answers);
    const stopped = { retiredAt: new Date(), retiredBy: "u1" };
    await tx.update(answers).set(stopped);
    await tx.insert(answers).values(
      Array.from({ length: 98 }, () => ({
        ...row,
        ...stopped,
        id: undefined,
      })),
    );
  });
  const guest: Member = { ...approver(ws), guest: true };
  const two = [second.askId, third.askId];
  const drafts = await Promise.all(two.map((id) => offered(ws, id)));
  const both = await Promise.all(
    two.map((id, i) => save(ws, { askId: id }, drafts[i], undefined, guest)),
  );
  const full = {
    ok: false,
    why: "refused",
    problem: "A guest shop keeps 100 answers, and this one has them.",
  };
  expect(both.filter((r) => typeof r === "object" && r.ok)).toHaveLength(1);
  expect(both).toContainEqual(full);
  expect(await all(ws)).toHaveLength(100);

  // Nor can the 101st be an edit. A real shop goes on.
  const [last] = await live(ws);
  const edit = { answerId: last };
  expect(await save(ws, edit, drafts[0], undefined, guest)).toEqual(full);
  expect(await save(ws, edit, drafts[0])).toMatchObject({ ok: true });
  expect(await all(ws)).toHaveLength(101);
});

/** What a page showed of an answer in force. */
const fresh: Seen = {
  stops: [],
  wrongAt: null,
  newestPolicy: builtIn.policyVersion,
};

describe.concurrent("who may", () => {
  test("a viewer can save, edit, confirm and retire nothing", async () => {
    const { ws, askId, proposalId } = await late();
    const draft = await offered(ws, askId);
    const viewer: Member = { ...approver(ws), role: "viewer" };
    expect(await save(ws, { askId }, draft, undefined, viewer)).toBe(
      "forbidden",
    );
    expect(await all(ws)).toEqual([]);
    const id = await saved(ws, { askId }, draft);
    await use(ws, id, "case1", proposalId);
    const before = await all(ws);
    const now = new Date();
    expect(
      await withWorkspace(ws, async (tx) => [
        await saveAnswer(tx, viewer, { answerId: id, seen: fresh }, draft, now),
        await confirmAnswer(tx, viewer, id, fresh, now),
        await retireAnswer(tx, viewer, id, now),
        await markWrong(tx, viewer, id, "case1", now),
      ]),
    ).toEqual(["forbidden", "forbidden", "forbidden", "forbidden"]);
    expect(await all(ws)).toEqual(before);
  });

  test("another workspace's ask or answer is not found", async () => {
    const { ws, askId, proposalId } = await late();
    const draft = await offered(ws, askId);
    const id = await saved(ws, { askId }, draft);
    await use(ws, id, "case1", proposalId);
    const other = await shop();
    const stranger = approver(other);
    const now = new Date();
    expect(
      await withWorkspace(other, async (tx) => [
        await offerFor(tx, askId),
        await preview(tx, { askId }, draft),
        await preview(tx, { answerId: id }, draft),
        await saveAnswer(tx, stranger, { askId }, draft, now),
        await saveAnswer(
          tx,
          stranger,
          { answerId: id, seen: fresh },
          draft,
          now,
        ),
        await confirmAnswer(tx, stranger, id, fresh, now),
        await retireAnswer(tx, stranger, id, now),
        await markWrong(tx, stranger, id, "case1", now),
      ]),
    ).toEqual([
      null,
      { of: 1, matches: [], overlaps: [] },
      { of: 1, matches: [], overlaps: [] },
      "not_found",
      "not_found",
      "not_found",
      "not_found",
      "not_found",
    ]);
    expect(await live(ws)).toEqual([id]);
  });
});

test("the preview counts matching cases and names them, and leaves out cases from before this phase", async () => {
  const { ws, askId, proposalId } = await late();
  const draft = await offered(ws, askId);
  // Asked before there is an answer to clear them.
  await ask(ws, "case2", { choice: null });
  const used = await ask(ws, "case3", { choice: null });
  const id = await saved(ws, { askId }, draft);
  await use(ws, id, "case3", used.proposalId);
  // Asked before facts were kept.
  await withWorkspace(ws, async (tx) => {
    await tx.insert(cases).values({
      workspaceId,
      id: "old",
      fromEmail: "c1@example.com",
      subject: "Before",
      message: "Please help.",
      state: "waiting",
      createdAt: new Date(Date.now() - DAY),
    });
    await openAsk(tx, {
      caseId: "old",
      proposalId: null,
      rule: "late_parcel",
      question: "Late?",
      found: [],
      wouldDo: "",
    });
  });
  await use(ws, id, "case1", proposalId);
  const look = (from: Source, d: AnswerDraft) =>
    withWorkspace(ws, (tx) => preview(tx, from, d));

  const found = await look({ answerId: id }, draft);
  expect(found).toEqual({
    of: 4,
    matches: [
      { caseId: "case3", subject: "Help with case3" },
      { caseId: "case2", subject: "Help with case2" },
      { caseId: "case1", subject: "Help" },
    ],
    // An edit does not overlap the answer it edits.
    overlaps: [],
  });
  const narrow = { ...draft, when: { ...any, daysLateAtLeast: 10 } };
  expect((await look({ answerId: id }, narrow)).matches).toEqual([]);

  // From another ask of the same kind, the saved answer is in the way.
  // A replacement, which that answer does not allow, so the gate still asks.
  const next = await ask(ws, "case4", {
    draft: { ...refundHat, action: "replacement", amountCents: null },
  });
  expect(await look({ askId: next.askId }, draft)).toMatchObject({
    of: 5,
    overlaps: [{ id }],
  });
});
