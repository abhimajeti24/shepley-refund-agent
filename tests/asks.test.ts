import { eq } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { story } from "@/app/(app)/cases/[id]/story";
import {
  Choice,
  decide,
  type Facts,
  factsOf,
  openAsk,
  undoDecision,
} from "@/asks/asks";
import { askDetail, everAsked, openAsks } from "@/asks/queries";
import { orderChanged } from "@/asks/question";
import { askWords, headingOf } from "@/asks/words";
import { AuthError, type Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
} from "@/db/schema";
import { Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { setStopped, stopped } from "@/shop/stop";
import { owner } from "./helpers/db";
import { shop as anyShop, now, type Setup } from "./helpers/shop";

/** An order of today with no parcel on record, whose facts are written out below. */
const shop = (setup: Setup = {}) =>
  anyShop({ ordered: now, due: null, ...setup });

/** Drizzle wraps database errors, so the Postgres message sits on `cause`. */
const reason = async (run: Promise<unknown>) =>
  run.then(
    () => "nothing was refused",
    (e) => String(e.cause?.message ?? e.message),
  );

/** The sample shop's case1 with one proposal, one ask about it and one execution. */
const asked = async () => {
  const ws = await shop();
  await withWorkspace(ws, async (tx) => {
    await tx.insert(proposals).values({
      workspaceId: ws,
      id: "p1",
      caseId: "case1",
      action: "refund",
      orderNumber: 10001,
      lines: [{ lineId: "o1-hat", quantity: 1 }],
      amountCents: 2400,
      clauses: ["4.1"],
      reply: "Refunded.",
      hash: "h1",
      author: "agent",
    });
    await tx.insert(asks).values({
      workspaceId: ws,
      id: "ask1",
      caseId: "case1",
      proposalId: "p1",
      rule: "over_limit",
      question: "Refund $24.00?",
      found: [],
      wouldDo: "Refund $24.00",
    });
    await tx.insert(executions).values({
      workspaceId: ws,
      id: "x1",
      proposalId: "p1",
      state: "pending",
    });
  });
  return ws;
};
const decision = (ws: string, userId: string) => ({
  workspaceId: ws,
  askId: "ask1",
  choice: "approve" as const,
  proposalId: "p1",
  proposalHash: "h1",
  userId,
});

describe.concurrent("the tables keep their promises", () => {
  test("a second decision on one ask is refused", async () => {
    const ws = await asked();
    await withWorkspace(ws, (tx) =>
      tx.insert(decisions).values(decision(ws, "u1")),
    );
    const second = withWorkspace(ws, (tx) =>
      tx.insert(decisions).values(decision(ws, "u2")),
    );
    expect(await reason(second)).toMatch(/duplicate key.*decisions/);
  });

  test("the app cannot edit a proposal, an ask or a decision", async () => {
    const ws = await asked();
    await withWorkspace(ws, (tx) =>
      tx.insert(decisions).values(decision(ws, "u1")),
    );
    const refused = (run: Parameters<typeof withWorkspace>[1]) =>
      reason(withWorkspace(ws, run));
    expect(
      await Promise.all([
        refused((tx) => tx.update(proposals).set({ amountCents: 1 })),
        refused((tx) => tx.delete(proposals)),
        refused((tx) => tx.update(asks).set({ question: "?" })),
        refused((tx) => tx.update(decisions).set({ userId: "u2" })),
        refused((tx) => tx.delete(decisions)),
      ]),
    ).toEqual([
      "permission denied for table proposals",
      "permission denied for table proposals",
      "permission denied for table asks",
      "permission denied for table decisions",
      "permission denied for table decisions",
    ]);
  });

  test("the app can move an execution's state but not its proposal", async () => {
    const ws = await asked();
    await withWorkspace(ws, (tx) =>
      tx
        .update(executions)
        .set({ state: "done", providerRef: "r1", updatedAt: new Date() })
        .where(eq(executions.id, "x1")),
    );
    const moved = withWorkspace(ws, (tx) =>
      tx.update(executions).set({ proposalId: "p2" }),
    );
    expect(await reason(moved)).toBe("permission denied for table executions");
    const again = withWorkspace(ws, (tx) =>
      tx.insert(executions).values({
        workspaceId: ws,
        id: "x2",
        proposalId: "p1",
        state: "pending",
      }),
    );
    expect(await reason(again)).toMatch(/duplicate key.*executions_proposal/);
  });
});

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const approver = (workspaceId: string, userId = "u1"): Member => ({
  userId,
  workspaceId,
  role: "approver",
});
/** case1 with the agent's refund waiting on a person. */
const waiting = async () => {
  const ws = await shop();
  const { p, ask } = await withWorkspace(ws, async (tx) => {
    const p = await saveProposal(tx, "case1", refundHat, "agent");
    const ask = await openAsk(tx, {
      caseId: "case1",
      proposalId: p.id,
      rule: "over_limit",
      question: "Refund the hat?",
      found: ["Arrived torn"],
      wouldDo: "Refund $24.00",
    });
    return { p, ask };
  });
  return { ws, p, ask };
};
/** case1 with a question that nobody drafted anything for. */
const undrafted = async (setup?: Setup, rule = "model_unavailable") => {
  const ws = await shop(setup);
  const ask = await withWorkspace(ws, (tx) =>
    openAsk(tx, {
      caseId: "case1",
      proposalId: null,
      rule,
      question: "This one is yours.",
      found: [],
      wouldDo: "",
    }),
  );
  return { ws, ask };
};
/** How the order of c1 looks in a new shop. */
const untouched: Facts = {
  status: "delivered",
  refundedCents: 0,
  settled: {},
  deliveredOn: null,
  storeCreditCents: 0,
  returnLabels: 0,
  misfit: [],
  hidden: false,
};
/** What the form sends. */
const finish = (
  proposal: Proposal,
  facts: Facts | null = untouched,
): Choice => ({
  choice: "change",
  proposal,
  seenHash: "",
  facts,
});
/** Undoes what was approved on an ask, and asks about that proposal again. */
const stoppedAgain = (
  ws: string,
  askId: string,
  proposalId: string,
  rule = "undone",
) =>
  withWorkspace(ws, async (tx) => {
    await undoDecision(tx, approver(ws), askId);
    return openAsk(tx, {
      caseId: "case1",
      proposalId,
      rule,
      question: "What should happen instead?",
      found: [],
      wouldDo: "",
    });
  });
/** case1 finished by hand, then stopped, so that it is asked about again. */
const byHand = async (
  rule?: string,
  proposal: Proposal = refundHat,
  setup?: Setup,
) => {
  const { ws, ask } = await undrafted(setup);
  await answer(ws, approver(ws), ask.id, finish(proposal));
  const [mine] = (await stored(ws)).proposals;
  return { ws, mine, ask: await stoppedAgain(ws, ask.id, mine.id, rule) };
};
/** The crew's draft, changed by a person, then stopped. */
const changedDraft = async () => {
  const { ws, p, ask } = await waiting();
  await answer(ws, approver(ws), ask.id, {
    choice: "change",
    proposal: { ...refundHat, amountCents: 1000 },
    seenHash: p.hash,
  });
  const mine = (await stored(ws)).proposals.find((x) => x.id !== p.id);
  if (!mine) throw new Error("Nothing was changed.");
  return { ws, mine, ask: await stoppedAgain(ws, ask.id, mine.id) };
};
const onlyReply: Proposal = {
  action: "reply_only",
  orderNumber: null,
  lines: [],
  amountCents: null,
  clauses: [],
  reply: "We are looking into it.",
};
const answer = (ws: string, m: Member, askId: string, c: Choice) =>
  withWorkspace(ws, (tx) => decide(tx, m, askId, c));
const stored = (ws: string) =>
  withWorkspace(ws, async (tx) => ({
    decisions: await tx.select().from(decisions),
    proposals: await tx.select().from(proposals),
    state: (await tx.select({ state: cases.state }).from(cases))[0].state,
  }));

test("a reason of 1,001 characters is refused, and so is a reply of 5,001", () => {
  const declined = (n: number) =>
    Choice.safeParse({ choice: "decline", reason: "x".repeat(n) }).success;
  const changed = (n: number) =>
    Choice.safeParse({
      choice: "change",
      proposal: { ...refundHat, reply: "x".repeat(n) },
      seenHash: "h1",
    }).success;
  expect([declined(1000), declined(1001)]).toEqual([true, false]);
  expect([changed(5000), changed(5001)]).toEqual([true, false]);
  const cited = (clauses: string[]) =>
    Choice.safeParse({
      choice: "change",
      proposal: { ...refundHat, clauses },
      seenHash: "h1",
    }).success;
  const clause = (n: number) => "4".repeat(n);
  expect([
    cited(Array(20).fill(clause(20))),
    cited(Array(21).fill(clause(1))),
    cited([clause(21)]),
  ]).toEqual([true, false, false]);
  // The crew's own drafts are held to no such thing.
  expect(
    Proposal.parse({ ...refundHat, reply: "x".repeat(5001) }),
  ).toBeTruthy();
});

describe.concurrent("the order as it was goes with the decision", () => {
  const eventOf = async (ws: string) => {
    const events = await withWorkspace(ws, (tx) =>
      tx
        .select({ data: caseEvents.data })
        .from(caseEvents)
        .where(eq(caseEvents.kind, "decision")),
    );
    return events.at(-1)?.data as Record<string, unknown>;
  };

  test("an approval keeps what the question showed", async () => {
    const { ws, p, ask } = await waiting();
    await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    expect(await eventOf(ws)).toEqual({
      askId: ask.id,
      choice: "approve",
      proposalId: p.id,
      reason: null,
      facts: untouched,
    });
  });

  test("an order that changes while the approval is stored does not slip in", async () => {
    const { ws, p, ask } = await waiting();
    const other = await owner.connect();
    try {
      await other.query("begin");
      await other.query(
        "update shop_orders set refunded_cents = 3900 where workspace_id = $1 and id = 'o1'",
        [ws],
      );
      const {
        rows: [{ pid }],
      } = await other.query("select pg_backend_pid() as pid");
      const approving = answer(ws, approver(ws), ask.id, {
        choice: "approve",
        proposalHash: p.hash,
      });
      // The answer has compared the order, and waits for its lock.
      await vi.waitFor(
        async () => {
          const { rows } = await other.query(
            "select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))",
            [pid],
          );
          expect(rows).toHaveLength(1);
        },
        { timeout: 10_000 },
      );
      await other.query("commit");
      expect(await approving).toEqual({ ok: true });
    } finally {
      other.release();
    }
    expect(await eventOf(ws)).toMatchObject({ facts: untouched });
    expect(await execute(ws, p.id, undefined, ask.id)).toBe("changed");
  });

  test("a choice made by hand keeps what the form showed", async () => {
    const { ws, ask } = await undrafted();
    await answer(ws, approver(ws), ask.id, finish(refundHat));
    expect(await eventOf(ws)).toMatchObject({ facts: untouched });
  });

  test("a changed draft keeps the facts of the order it names, not of the first one", async () => {
    const { ws, p, ask } = await waiting();
    await withWorkspace(ws, (tx) =>
      tx.insert(shopOrders).values({
        workspaceId: ws,
        id: "o3",
        number: 10003,
        customerId: "c1",
        status: "delivered",
        refundedCents: 700,
        totalCents: 5000,
        cardLast4: "4242",
        orderedAt: now,
      }),
    );
    await answer(ws, approver(ws), ask.id, {
      choice: "change",
      proposal: {
        ...refundHat,
        action: "store_credit",
        orderNumber: 10003,
        lines: [],
      },
      seenHash: p.hash,
    });
    const event = await eventOf(ws);
    expect(event).toMatchObject({
      facts: { ...untouched, refundedCents: 700 },
    });
    expect(
      await execute(ws, event.proposalId as string, undefined, ask.id),
    ).toBe("done");
  });

  test("a changed draft of the same order keeps what the question showed", async () => {
    const { ws, p, ask } = await waiting();
    await answer(ws, approver(ws), ask.id, {
      choice: "change",
      proposal: { ...refundHat, amountCents: 1000 },
      seenHash: p.hash,
    });
    expect(await eventOf(ws)).toMatchObject({ facts: untouched });
  });

  test("a draft changed into a reply keeps none, whatever order it names", async () => {
    const { ws, p, ask } = await waiting();
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "change",
        proposal: { ...onlyReply, orderNumber: 99999 },
        seenHash: p.hash,
      }),
    ).toEqual({ ok: true });
    expect(await eventOf(ws)).toMatchObject({ facts: null });
  });

  test("a no is written as it always was", async () => {
    const { ws, ask } = await waiting();
    await answer(ws, approver(ws), ask.id, {
      choice: "decline",
      reason: "No.",
    });
    expect(await eventOf(ws)).toEqual({
      askId: ask.id,
      choice: "decline",
      proposalId: null,
      reason: "No.",
    });
  });

  test("a question from before labels were counted can be approved, and goes out", async () => {
    const { ws, p, ask } = await waiting();
    await owner.query(
      "update asks set facts = facts - 'returnLabels' where workspace_id = $1",
      [ws],
    );
    await withWorkspace(ws, (tx) =>
      tx.insert(shopActions).values({
        workspaceId: ws,
        id: "act_label",
        caseId: null,
        orderId: "o1",
        kind: "return_label",
        lines: [{ lineId: "o1-hat", quantity: 1 }],
      }),
    );
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "approve",
        proposalHash: p.hash,
      }),
    ).toEqual({ ok: true });
    expect(await execute(ws, p.id, undefined, ask.id)).toBe("done");
  });

  test("the timeline gives the reason of each question, also after a second yes", async () => {
    const { ws, p, ask } = await waiting();
    const yes = { choice: "approve", proposalHash: p.hash } as const;
    await answer(ws, approver(ws), ask.id, yes);
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 100 }),
    );
    await execute(ws, p.id, undefined, ask.id);
    const again = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: p.id,
        rule: "over_limit",
        question: "Refund the hat?",
        // A flagged message is told of first.
        found: [
          "The message says: “x”",
          orderChanged,
          "$1.00 more was refunded.",
        ],
        wouldDo: "",
      }),
    );
    await answer(ws, approver(ws), again.id, yes);
    expect(await execute(ws, p.id, undefined, again.id)).toBe("done");
    const told = await withWorkspace(ws, (tx) =>
      story(tx, "case1", approver(ws)),
    );
    expect(
      told?.entries.map((e) => e.text).filter((t) => t.startsWith("Asked")),
    ).toEqual([
      "Asked: over the shop's limit",
      "Asked because the order changed: over the shop's limit",
    ]);
  });

  test("the timeline says why it did not go out", async () => {
    const { ws, p, ask } = await waiting();
    await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 100 }),
    );
    await execute(ws, p.id, undefined, ask.id);
    const told = await withWorkspace(ws, (tx) =>
      story(tx, "case1", approver(ws)),
    );
    expect(told?.entries.at(-1)?.text).toBe(
      "The order had changed, so it didn't go out",
    );
    expect(told?.stays).toBe("");
  });
});

describe.concurrent("answering an ask", () => {
  test("opening an ask parks the case and notes the order as it stands", async () => {
    const { ws, ask } = await waiting();
    const [row] = await withWorkspace(ws, (tx) =>
      tx.select().from(asks).where(eq(asks.id, ask.id)),
    );
    expect(row.facts).toEqual({
      status: "delivered",
      refundedCents: 0,
      settled: {},
      deliveredOn: null,
      storeCreditCents: 0,
      returnLabels: 0,
      misfit: [],
      hidden: false,
    });
    expect((await stored(ws)).state).toBe("waiting");
  });

  describe("about an order the shop does not have", () => {
    /** case1 with such a draft waiting on a person. */
    async function unknown(draft: Partial<Proposal>) {
      const ws = await shop();
      const { p, ask } = await withWorkspace(ws, async (tx) => {
        const proposal = { ...refundHat, orderNumber: 99999, ...draft };
        const p = await saveProposal(tx, "case1", proposal, "crew");
        const ask = await openAsk(tx, {
          caseId: "case1",
          proposalId: p.id,
          rule: "refused",
          question: "What should happen?",
          found: [],
          wouldDo: "",
        });
        return { p, ask };
      });
      return { ws, p, ask };
    }
    const noSuchOrder = {
      ok: false,
      why: "refused",
      problem: "No such order: 99999.",
    };

    test("it is asked without facts, and its page shows none", async () => {
      const { ws, ask } = await unknown({});
      const found = await withWorkspace(ws, (tx) =>
        askDetail(tx, ask.id, true),
      );
      expect(found).toMatchObject({
        ask: { facts: null },
        proposal: { orderNumber: 99999 },
        order: null,
        open: true,
      });
      expect((await stored(ws)).state).toBe("waiting");
    });

    test.each<[string, Partial<Proposal>]>([
      ["a refund", {}],
      ["store credit", { action: "store_credit", lines: [] }],
      ["a replacement", { action: "replacement", amountCents: null }],
      ["a return label", { action: "return_label", amountCents: null }],
      ["a cancellation", { action: "cancel_order", lines: [] }],
    ])("%s is refused in words, approved or changed, and never goes out", async (_, draft) => {
      const { ws, p, ask } = await unknown(draft);
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "approve",
          proposalHash: p.hash,
        }),
      ).toEqual(noSuchOrder);
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal: {
            ...refundHat,
            orderNumber: 99999,
            ...draft,
            reply: "Another.",
          },
          seenHash: p.hash,
        }),
      ).toEqual(noSuchOrder);
      expect((await stored(ws)).decisions).toEqual([]);
      // Nor does the executor do it, should it ever be told to.
      await withWorkspace(ws, (tx) =>
        tx.update(cases).set({ state: "working" }),
      );
      expect(await execute(ws, p.id)).toBe("refused");
      expect(
        await withWorkspace(ws, (tx) => tx.select().from(shopActions)),
      ).toEqual([]);
    });

    test.each<[string, (hash: string) => Choice]>([
      [
        "changed to an order there is",
        (seenHash) => ({ choice: "change", proposal: refundHat, seenHash }),
      ],
      [
        "changed to a reply",
        (seenHash) => ({ choice: "change", proposal: onlyReply, seenHash }),
      ],
      ["declined", () => ({ choice: "decline", reason: "No such order." })],
      ["taken over", () => ({ choice: "take_over" })],
    ])("it can be %s", async (_, choice) => {
      const { ws, p, ask } = await unknown({});
      expect(await answer(ws, approver(ws), ask.id, choice(p.hash))).toEqual({
        ok: true,
      });
    });
  });

  test("approving stores one decision", async () => {
    const { ws, p, ask } = await waiting();
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "approve",
        proposalHash: p.hash,
      }),
    ).toEqual({ ok: true });
    const after = await stored(ws);
    expect(after.decisions).toMatchObject([
      {
        askId: ask.id,
        choice: "approve",
        proposalId: p.id,
        proposalHash: p.hash,
        userId: "u1",
      },
    ]);
    expect(after.state).toBe("working");
  });

  test("two approvals at once: one wins, the other learns who", async () => {
    const { ws, p, ask } = await waiting();
    const results = await Promise.all(
      ["u1", "u2"].map((u) =>
        answer(ws, approver(ws, u), ask.id, {
          choice: "approve",
          proposalHash: p.hash,
        }),
      ),
    );
    expect(results).toContainEqual({ ok: true });
    const lost = results.find((r) => typeof r === "object" && !r.ok);
    const { decisions: one } = await stored(ws);
    expect(one).toHaveLength(1);
    expect(lost).toEqual({
      ok: false,
      why: "answered",
      choice: "approve",
      by: one[0].userId,
      at: one[0].createdAt,
    });
  });

  test("an approval for an old version is stale", async () => {
    const { ws, p, ask } = await waiting();
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "approve",
        proposalHash: "an older version",
      }),
    ).toEqual({ ok: false, why: "stale", proposalHash: p.hash });
    expect((await stored(ws)).decisions).toEqual([]);
  });

  test("the order changed while it waited", async () => {
    const { ws, p, ask } = await waiting();
    await withWorkspace(ws, (tx) =>
      tx
        .update(shopOrders)
        .set({ refundedCents: 3900 })
        .where(eq(shopOrders.id, "o1")),
    );
    const result = await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    expect(result).toEqual({
      ok: false,
      why: "facts_changed",
      changes: [expect.stringMatching(/\$39\.00 more was refunded/)],
    });
    expect((await stored(ws)).decisions).toEqual([]);
  });

  test("store credit given on the order while it waited counts as a change", async () => {
    const { ws, p, ask } = await waiting();
    await withWorkspace(ws, (tx) =>
      tx.insert(shopActions).values({
        workspaceId: ws,
        id: "act_other",
        caseId: null,
        orderId: "o1",
        kind: "store_credit",
        amountCents: 2400,
        lines: [],
      }),
    );
    const result = await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    expect(result).toEqual({
      ok: false,
      why: "facts_changed",
      changes: [expect.stringMatching(/\$24\.00 in store credit was given/)],
    });
  });

  test("undo before it is carried out: the executor carries out nothing", async () => {
    const { ws, p, ask } = await waiting();
    await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), ask.id)),
    ).toBe("undone");
    expect(await execute(ws, p.id, undefined, ask.id)).toBe("undone");
    expect(
      await withWorkspace(ws, (tx) => tx.select().from(executions)),
    ).toEqual([]);
    expect((await stored(ws)).state).toBe("working");
  });

  test("undo once it is being carried out is too late, whatever the clock says", async () => {
    const { ws, p, ask } = await waiting();
    await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    expect(await execute(ws, p.id, undefined, ask.id)).toBe("done");
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), ask.id)),
    ).toBe("too_late");
  });

  test("undo of a decline, or of nothing, is not found", async () => {
    const { ws, ask } = await waiting();
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), ask.id)),
    ).toBe("not_found");
    await answer(ws, approver(ws), ask.id, {
      choice: "decline",
      reason: "No.",
    });
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), ask.id)),
    ).toBe("not_found");
  });

  test("a change is a new proposal and the original is untouched", async () => {
    const { ws, p, ask } = await waiting();
    const edited = { ...refundHat, amountCents: 2000, reply: "Here is $20." };
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "change",
        proposal: edited,
        seenHash: p.hash,
      }),
    ).toEqual({ ok: true });
    const after = await stored(ws);
    expect(after.proposals).toHaveLength(2);
    const original = after.proposals.find((r) => r.id === p.id);
    const made = after.proposals.find((r) => r.id !== p.id);
    expect(original).toMatchObject({ amountCents: 2400, hash: p.hash });
    expect(made).toMatchObject({ amountCents: 2000, author: "u1" });
    expect(after.decisions).toMatchObject([
      { choice: "change", proposalId: made?.id, proposalHash: made?.hash },
    ]);
  });

  test("a change that is impossible, or no change at all, is refused", async () => {
    const { ws, p, ask } = await waiting();
    for (const [proposal, problem] of [
      [
        { ...refundHat, amountCents: 99_999 },
        /^The amount must be above zero and at most \$102\.00\.$/,
      ],
      [refundHat, /same/],
    ] as const)
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal,
          seenHash: p.hash,
        }),
      ).toEqual({
        ok: false,
        why: "refused",
        problem: expect.stringMatching(problem),
      });
    const after = await stored(ws);
    expect(after.decisions).toEqual([]);
    expect(after.proposals).toHaveLength(1);
    expect(after.state).toBe("waiting");
  });

  test("stopped: an approval is stored but nothing is carried out until resumed", async () => {
    const { ws, p, ask } = await waiting();
    const admin: Member = { userId: "a1", workspaceId: ws, role: "admin" };
    await withWorkspace(ws, (tx) => setStopped(tx, admin, true));
    expect(await withWorkspace(ws, stopped)).toBe(true);
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "approve",
        proposalHash: p.hash,
      }),
    ).toEqual({ ok: true });
    expect(await execute(ws, p.id)).toBe("paused");
    const held = await stored(ws);
    expect(held.decisions).toHaveLength(1);
    expect(held.state).toBe("working");
    expect(
      await withWorkspace(ws, (tx) => tx.select().from(executions)),
    ).toEqual([]);

    await withWorkspace(ws, (tx) => setStopped(tx, admin, false));
    expect(await withWorkspace(ws, stopped)).toBe(false);
    expect(await execute(ws, p.id)).toBe("done");
    expect((await stored(ws)).state).toBe("closed");
  });

  test("only an admin can stop runs", async () => {
    const { ws } = await waiting();
    const refused = withWorkspace(ws, (tx) =>
      setStopped(tx, approver(ws), true),
    );
    await expect(refused).rejects.toBeInstanceOf(AuthError);
    expect(await withWorkspace(ws, stopped)).toBe(false);
  });

  test("a viewer cannot answer", async () => {
    const { ws, p, ask } = await waiting();
    expect(
      await answer(ws, { ...approver(ws), role: "viewer" }, ask.id, {
        choice: "approve",
        proposalHash: p.hash,
      }),
    ).toBe("forbidden");
    expect((await stored(ws)).decisions).toEqual([]);
  });

  test("another workspace's ask is not found", async () => {
    const [{ p, ask }, other] = await Promise.all([waiting(), shop()]);
    expect(
      await answer(other, approver(other), ask.id, {
        choice: "approve",
        proposalHash: p.hash,
      }),
    ).toBe("not_found");
  });

  test("decline needs a reason", async () => {
    const { ws, ask } = await waiting();
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "decline",
        reason: "  ",
      }),
    ).toMatchObject({ ok: false, why: "refused" });
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "decline",
        reason: "The tear is from wear.",
      }),
    ).toEqual({ ok: true });
    const after = await stored(ws);
    expect(after.decisions).toMatchObject([
      { choice: "decline", reason: "The tear is from wear." },
    ]);
    expect(after.state).toBe("working");
  });

  test.each([
    "recording_over",
    "model_unavailable",
  ])("%s: nothing can carry it on, so an answer is refused and taking over is not", async (rule) => {
    const ws = await shop();
    // The rule decides, not the words: older asks still invite an answer.
    const ask = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: null,
        rule,
        question: "The recording ends here. What should happen?",
        found: [],
        wouldDo: "",
      }),
    );
    const events = () => withWorkspace(ws, (tx) => tx.$count(caseEvents));
    const before = await events();
    expect(
      await answer(ws, approver(ws), ask.id, {
        choice: "decline",
        reason: "Refund half of it.",
      }),
    ).toEqual({
      ok: false,
      why: "refused",
      problem: "Nothing can carry this on, so a person finishes it.",
    });
    expect(await events()).toBe(before);
    expect(await stored(ws)).toMatchObject({
      decisions: [],
      state: "waiting",
    });
    expect(
      await answer(ws, approver(ws), ask.id, { choice: "take_over" }),
    ).toEqual({ ok: true });
    expect((await stored(ws)).state).toBe("taken_over");
  });

  test("a person finishes what nobody drafted: their own proposal is stored, and the case goes on", async () => {
    const { ws, ask } = await undrafted();
    expect(await answer(ws, approver(ws), ask.id, finish(refundHat))).toEqual({
      ok: true,
    });
    const after = await stored(ws);
    expect(after.proposals).toMatchObject([{ ...refundHat, author: "u1" }]);
    const [{ id, hash }] = after.proposals;
    expect(after.decisions).toMatchObject([
      { askId: ask.id, choice: "change", proposalId: id, proposalHash: hash },
    ]);
    expect(after.state).toBe("working");
    // Sent twice, or by two people: the first one stands.
    expect(
      await answer(ws, approver(ws, "u2"), ask.id, finish(refundHat)),
    ).toMatchObject({ ok: false, why: "answered", by: "u1" });
    expect((await stored(ws)).proposals).toHaveLength(1);
    expect(await execute(ws, id, undefined, ask.id)).toBe("done");
    expect((await stored(ws)).state).toBe("closed");
  });

  test.each<[string, Partial<Proposal>, RegExp]>([
    [
      "more than is left",
      { amountCents: 10_201 },
      /^The amount must be above zero and at most \$102\.00\.$/,
    ],
    [
      "nothing",
      { amountCents: 0 },
      /^The amount must be above zero and at most \$102\.00\.$/,
    ],
    [
      "an item of another order",
      { lines: [{ lineId: "o2-hat", quantity: 1 }] },
      /is not in order 10001/,
    ],
    [
      "more of an item than was bought, in two parts",
      {
        lines: [
          { lineId: "o1-hat", quantity: 1 },
          { lineId: "o1-hat", quantity: 1 },
        ],
      },
      /1 left to settle, not 2/,
    ],
    ["no item", { lines: [] }, /^Missing items/],
    [
      "another customer's order",
      { orderNumber: 10002, lines: [{ lineId: "o2-hat", quantity: 1 }] },
      /^No such order/,
    ],
    ["no reply", { reply: " " }, /^Missing reply/],
    [
      "a reply about another customer's order",
      {
        action: "reply_only",
        orderNumber: 10002,
        lines: [],
        amountCents: null,
      },
      /^A reply changes no order/,
    ],
  ])("whatever a browser sends, finishing with %s is refused", async (_, wrong, problem) => {
    const { ws, ask } = await undrafted();
    expect(
      await answer(
        ws,
        approver(ws),
        ask.id,
        finish({ ...refundHat, ...wrong }),
      ),
    ).toEqual({
      ok: false,
      why: "refused",
      problem: expect.stringMatching(problem),
    });
    expect(await stored(ws)).toEqual({
      decisions: [],
      proposals: [],
      state: "waiting",
    });
  });

  test("a stranger's ticket takes a reply and no order", async () => {
    const { ws, ask } = await undrafted({ customerId: null });
    expect(
      await answer(ws, approver(ws), ask.id, finish(refundHat)),
    ).toMatchObject({ ok: false, problem: "No such order: 10001." });
    expect(await answer(ws, approver(ws), ask.id, finish(onlyReply))).toEqual({
      ok: true,
    });
  });

  describe("an order that is not as the person saw it", () => {
    /** Something that another ticket did to the order of c1. */
    const meanwhile = (
      ws: string,
      kind: "store_credit" | "replacement" | "refund" | "return_label",
      amountCents: number | null,
    ) =>
      withWorkspace(ws, async (tx) => {
        await tx.insert(shopActions).values({
          workspaceId: ws,
          id: `other_${kind}`,
          caseId: null,
          orderId: "o1",
          kind,
          amountCents,
          lines:
            kind === "store_credit" ? [] : [{ lineId: "o1-hat", quantity: 1 }],
        });
        if (kind === "refund")
          await tx
            .update(shopOrders)
            .set({ refundedCents: amountCents ?? 0 })
            .where(eq(shopOrders.id, "o1"));
      });
    const credit: Proposal = {
      ...refundHat,
      action: "store_credit",
      lines: [],
    };
    const stove: Proposal = {
      ...refundHat,
      lines: [{ lineId: "o1-stove", quantity: 1 }],
    };

    test.each<
      [
        string,
        Parameters<typeof meanwhile>[1],
        number | null,
        Proposal,
        string[],
      ]
    >([
      [
        "store credit was given",
        "store_credit",
        2400,
        refundHat,
        ["$24.00 in store credit was given."],
      ],
      [
        "an item was refunded, and credit is given for it",
        "refund",
        2400,
        credit,
        [
          "$24.00 more was refunded.",
          "1 more of hat was refunded or replaced.",
        ],
      ],
      [
        "an item was replaced, and another is refunded",
        "replacement",
        null,
        stove,
        ["1 more of hat was refunded or replaced."],
      ],
      [
        "a return label was sent, and another is chosen",
        "return_label",
        null,
        { ...stove, action: "return_label", amountCents: null },
        ["The number of return labels sent went from 0 to 1."],
      ],
    ])("%s: nothing is stored, and the next answer passes", async (_, kind, cents, proposal, changes) => {
      const { ws, ask } = await undrafted();
      await meanwhile(ws, kind, cents);
      const facts = await withWorkspace(ws, (tx) =>
        factsOf(tx, "case1", 10001),
      );
      expect(await answer(ws, approver(ws), ask.id, finish(proposal))).toEqual({
        ok: false,
        why: "order_changed",
        changes,
        facts,
      });
      expect(await stored(ws)).toEqual({
        decisions: [],
        proposals: [],
        state: "waiting",
      });
      expect(
        await answer(ws, approver(ws), ask.id, finish(proposal, facts)),
      ).toEqual({ ok: true });
    });

    test("the same holds for what is chosen again after an undo", async () => {
      const { ws, mine, ask } = await byHand("undone", onlyReply);
      await meanwhile(ws, "store_credit", 2400);
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal: refundHat,
          seenHash: mine.hash,
          facts: untouched,
        }),
      ).toMatchObject({ ok: false, why: "order_changed" });
    });

    test("without what the person saw it is refused", async () => {
      const { ws, ask } = await undrafted();
      expect(
        await answer(ws, approver(ws), ask.id, finish(refundHat, null)),
      ).toEqual({
        ok: false,
        why: "refused",
        problem: "Choose the order again, so it is clear what you saw.",
      });
      expect((await stored(ws)).decisions).toEqual([]);
    });

    test.each<[string, Partial<Facts>]>([
      ["more credit than was given", { storeCreditCents: 9900 }],
      ["more refunded than was", { refundedCents: 9900 }],
      ["an item that does not exist", { settled: { nothing: 1 } }],
      ["another status", { status: "processing" }],
      ["a day it did not arrive", { deliveredOn: "2026-12-24" }],
      ["a label nobody sent", { returnLabels: 1 }],
    ])("made up, with %s, it does not pass", async (_, part) => {
      const { ws, ask } = await undrafted();
      expect(
        await answer(
          ws,
          approver(ws),
          ask.id,
          finish(refundHat, { ...untouched, ...part }),
        ),
      ).toMatchObject({ ok: false, why: "order_changed" });
      expect((await stored(ws)).decisions).toEqual([]);
    });

    test("what is no such thing at all is not read", () => {
      const reads = (facts: unknown) =>
        Choice.safeParse({ ...finish(refundHat), facts }).success;
      expect(reads(untouched)).toBe(true);
      expect(reads({ ...untouched, storeCreditCents: undefined })).toBe(false);
      expect(reads({ ...untouched, refundedCents: "0" })).toBe(false);
      expect(reads({ ...untouched, returnLabels: "0" })).toBe(false);
      expect(reads({ ...untouched, settled: { hat: 0.5 } })).toBe(false);
      expect(
        reads({
          ...untouched,
          settled: Object.fromEntries(
            Array.from({ length: 201 }, (_, i) => [`l${i}`, 1]),
          ),
        }),
      ).toBe(false);
    });

    test("from a form opened before labels were counted, it is read and passes", async () => {
      const { returnLabels: _, ...older } = untouched;
      const { ws, ask } = await undrafted();
      await meanwhile(ws, "return_label", null);
      const sent = Choice.parse(finish(refundHat, older));
      expect(await answer(ws, approver(ws), ask.id, sent)).toEqual({
        ok: true,
      });
    });

    test("a draft of the crew's is changed without it, as before", async () => {
      const { ws, p, ask } = await waiting();
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal: { ...refundHat, amountCents: 1000 },
          seenHash: p.hash,
        }),
      ).toEqual({ ok: true });
    });
  });

  describe("what a person finished by hand, asked about again", () => {
    test("can be changed in its items too, against its own hash", async () => {
      const { ws, mine, ask } = await byHand();
      const stove: Proposal = {
        ...refundHat,
        lines: [{ lineId: "o1-stove", quantity: 1 }],
      };
      expect(
        await answer(ws, approver(ws), ask.id, finish(stove)),
      ).toMatchObject({ why: "stale", proposalHash: mine.hash });
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal: stove,
          seenHash: mine.hash,
          facts: untouched,
        }),
      ).toEqual({ ok: true });
      const { decisions, proposals } = await stored(ws);
      const chosen = decisions.find((d) => d.askId === ask.id)?.proposalId;
      expect(proposals.find((p) => p.id === chosen)).toMatchObject(stove);
      expect(await execute(ws, chosen as string, undefined, ask.id)).toBe(
        "done",
      );
      expect(
        await withWorkspace(ws, (tx) =>
          tx.select({ lines: shopActions.lines }).from(shopActions),
        ),
      ).toEqual([{ lines: stove.lines }]);
    });

    test.each([
      "undone",
      "unable",
      "over_limit",
    ])("%s: a reply still names no order", async (rule) => {
      const { ws, mine, ask } = await byHand(rule);
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal: { ...onlyReply, orderNumber: 10002 },
          seenHash: mine.hash,
        }),
      ).toEqual({
        ok: false,
        why: "refused",
        problem: "A reply changes no order, so it names none.",
      });
    });

    test("a change on the order it was about stops any answer, also one without it", async () => {
      const { ws, mine, ask } = await byHand();
      await withWorkspace(ws, (tx) =>
        tx
          .update(shopOrders)
          .set({ refundedCents: 100 })
          .where(eq(shopOrders.id, "o1")),
      );
      expect(
        await answer(ws, approver(ws), ask.id, {
          choice: "change",
          proposal: onlyReply,
          seenHash: mine.hash,
        }),
      ).toEqual({
        ok: false,
        why: "facts_changed",
        changes: ["$1.00 more was refunded."],
      });
    });
  });

  test("once nobody reads an answer on a case, a no is refused on its later asks too", async () => {
    const { ws, ask } = await undrafted();
    await answer(ws, approver(ws), ask.id, finish(refundHat));
    const [mine] = (await stored(ws)).proposals;
    const again = await stoppedAgain(ws, ask.id, mine.id);
    expect(
      (await withWorkspace(ws, (tx) => askDetail(tx, again.id, true)))
        ?.onlyAPerson,
    ).toBe(true);
    expect(
      await answer(ws, approver(ws), again.id, {
        choice: "decline",
        reason: "Not this.",
      }),
    ).toEqual({
      ok: false,
      why: "refused",
      problem: "Nothing can carry this on, so a person finishes it.",
    });
    expect(
      await answer(ws, approver(ws), again.id, {
        choice: "approve",
        proposalHash: mine.hash,
      }),
    ).toEqual({ ok: true });
  });

  test("taking over ends the agent's part", async () => {
    const { ws, ask } = await waiting();
    expect(
      await answer(ws, approver(ws), ask.id, { choice: "take_over" }),
    ).toEqual({ ok: true });
    expect((await stored(ws)).state).toBe("taken_over");
  });

  test("a question that was put again is answered only in its newer form", async () => {
    const { ws, p, ask } = await waiting();
    const again = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: p.id,
        rule: "over_limit",
        question: "Refund the hat?",
        found: [],
        wouldDo: "Refund $24.00",
      }),
    );
    const no = { choice: "decline", reason: "Not this time." } as const;
    expect(await answer(ws, approver(ws), ask.id, no)).toEqual({
      ok: false,
      why: "refused",
      problem: expect.stringMatching(/newer/),
    });
    expect(await answer(ws, approver(ws), again.id, no)).toEqual({ ok: true });
  });
});

describe.concurrent("the asks screen", () => {
  test("lists only questions still waiting on a person, in their newest form", async () => {
    const { ws, p, ask } = await waiting();
    const listed = () => withWorkspace(ws, (tx) => openAsks(tx));
    expect(await withWorkspace(ws, (tx) => everAsked(tx))).toBe(true);
    expect(await listed()).toMatchObject([
      { id: ask.id, question: "Refund the hat?", customer: expect.any(String) },
    ]);
    const again = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: p.id,
        rule: "over_limit",
        question: "Refund the hat, now?",
        found: [],
        wouldDo: "Refund $24.00",
      }),
    );
    expect((await listed()).map((a) => a.id)).toEqual([again.id]);
    await answer(ws, approver(ws), again.id, {
      choice: "approve",
      proposalHash: p.hash,
    });
    expect(await listed()).toEqual([]);
  });

  test("an ask knows whether it was put again", async () => {
    const { ws, p, ask } = await waiting();
    const newer = async () =>
      (await withWorkspace(ws, (tx) => askDetail(tx, ask.id)))?.newer;
    expect(await newer()).toBeNull();
    const again = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: p.id,
        rule: "over_limit",
        question: "Refund the hat, now?",
        found: [],
        wouldDo: "Refund $24.00",
      }),
    );
    expect(await newer()).toBe(again.id);
  });

  test("a case's page never leads to a question that was put again", async () => {
    const { ws, p, ask } = await waiting();
    const open = async () =>
      (await withWorkspace(ws, (tx) => story(tx, "case1", approver(ws))))
        ?.openAskId;
    expect(await open()).toBe(ask.id);
    const again = await withWorkspace(ws, (tx) =>
      openAsk(tx, {
        caseId: "case1",
        proposalId: p.id,
        rule: "over_limit",
        question: "Refund the hat, now?",
        found: [],
        wouldDo: "Refund $24.00",
      }),
    );
    expect(await open()).toBe(again.id);
    // The older one never gets an answer of its own.
    await answer(ws, approver(ws), again.id, {
      choice: "decline",
      reason: "Not this time.",
    });
    expect(await open()).toBeNull();
  });

  describe("the orders a person can choose from", () => {
    const detail = (ws: string, askId: string, approver = true) =>
      withWorkspace(ws, (tx) => askDetail(tx, askId, approver));
    /** More orders of c1, each with one hat. */
    const more = (ws: string, numbers: number[]) =>
      withWorkspace(ws, async (tx) => {
        await tx.insert(shopOrders).values(
          numbers.map((number) => ({
            workspaceId: ws,
            id: `x${number}`,
            number,
            customerId: "c1",
            status: "delivered" as const,
            totalCents: 2400,
            cardLast4: "4242",
            orderedAt: now,
          })),
        );
        await tx.insert(shopOrderLines).values(
          numbers.map((number) => ({
            workspaceId: ws,
            id: `x${number}-hat`,
            orderId: `x${number}`,
            productId: "hat",
            quantity: 1,
            unitCents: 2400,
          })),
        );
      });

    test("are the sender's own, with what is left of each item", async () => {
      const { ws, ask } = await undrafted({
        refundedCents: 3900,
        // Another customer's order, which stays out of it.
        message: "It is about order 10002.",
      });
      await withWorkspace(ws, (tx) =>
        tx.insert(shopActions).values(
          (["refund", "replacement", "return_label"] as const).map(
            (kind, i) => ({
              workspaceId: ws,
              id: `act${i}`,
              caseId: null,
              orderId: "o1",
              kind,
              amountCents: kind === "refund" ? 3900 : null,
              lines: [
                {
                  lineId: kind === "refund" ? "o1-stove" : "o1-hat",
                  quantity: 1,
                },
              ],
            }),
          ),
        ),
      );
      const found = await detail(ws, ask.id);
      expect(found?.orders).toEqual([
        {
          number: 10001,
          status: "delivered",
          orderedOn: now,
          totalCents: 10200,
          refundedCents: 3900,
          facts: {
            status: "delivered",
            refundedCents: 3900,
            settled: { "o1-hat": 1, "o1-stove": 1 },
            deliveredOn: null,
            storeCreditCents: 0,
            returnLabels: 1,
            misfit: [],
            hidden: false,
          },
          inTheWay: [],
          elsewhere: [],
          lines: [
            {
              id: "o1-hat",
              name: "hat",
              quantity: 1,
              left: 0,
              paidCents: 2400,
            },
            {
              id: "o1-stove",
              name: "stove",
              quantity: 2,
              left: 1,
              paidCents: 3900,
            },
          ],
        },
      ]);
      expect(found?.noOrder).toBeNull();
    });

    test("are at most 20: those the ticket names, then the newest", async () => {
      const { ws, ask } = await undrafted({
        message: "Order #10001, or was it 20003? Not 2000, nor 1000100.",
      });
      const numbers = Array.from({ length: 25 }, (_, i) => 20001 + i);
      await more(ws, [...numbers, 2000]);
      const orders = (await detail(ws, ask.id))?.orders ?? [];
      expect(orders.map((o) => o.number)).toEqual([
        20003,
        10001,
        2000,
        ...numbers
          .filter((n) => n !== 20003)
          .reverse()
          .slice(0, 17),
      ]);
      expect(orders.every((o) => o.lines.length > 0)).toBe(true);
    });

    test("are none, with the reason, for a sender who is no customer, or two", async () => {
      const { ws, ask } = await undrafted({ customerId: null });
      await withWorkspace(ws, (tx) =>
        tx.update(cases).set({ fromEmail: "nobody@example.com" }),
      );
      expect(await detail(ws, ask.id)).toMatchObject({
        orders: [],
        noOrder:
          "This address belongs to no customer, so there is no order to change.",
      });
      await withWorkspace(ws, async (tx) => {
        await tx.update(cases).set({ fromEmail: "Both@example.com" });
        await tx.update(shopCustomers).set({ email: "both@example.com" });
      });
      expect(await detail(ws, ask.id)).toMatchObject({
        orders: [],
        noOrder:
          "Two customers have this address, so it is not clear whose order this is.",
      });
    });

    test("are none, with another reason, for a customer who never ordered", async () => {
      const { ws, ask } = await undrafted();
      await owner.query("delete from shop_orders where workspace_id = $1", [
        ws,
      ]);
      expect(await detail(ws, ask.id)).toMatchObject({
        orders: [],
        noOrder: "This customer has no orders, so there is none to change.",
      });
    });

    test("are read only where the member can finish the ticket", async () => {
      const { ws, ask } = await undrafted();
      const orders = async (askId: string, approver?: boolean) =>
        (await detail(ws, askId, approver))?.orders.length;
      expect(await orders(ask.id)).toBe(1);
      expect(await orders(ask.id, false)).toBe(0);
      await answer(ws, approver(ws), ask.id, { choice: "take_over" });
      expect(await orders(ask.id)).toBe(0);
      const drafted = await waiting();
      expect((await detail(drafted.ws, drafted.ask.id))?.orders).toEqual([]);
    });

    test.each([
      "undone",
      "unable",
      "over_limit",
    ])("%s: are read again for what a person finished by hand", async (rule) => {
      const { ws, ask } = await byHand(rule);
      expect(await detail(ws, ask.id)).toMatchObject({
        byHand: true,
        orders: [{ number: 10001 }],
      });
      expect(await detail(ws, ask.id, false)).toMatchObject({ orders: [] });
    });

    test("are not read for a draft of the crew's that a person changed", async () => {
      const { ws, ask } = await changedDraft();
      expect(await detail(ws, ask.id)).toMatchObject({
        byHand: false,
        orders: [],
        noOrder: null,
      });
    });

    test("carry the facts that the server compares, each its own", async () => {
      const { ws, ask } = await undrafted({
        due: now,
        delivered: new Date("2026-12-20T09:00:00Z"),
      });
      await more(ws, [20001, 20002]);
      await withWorkspace(ws, (tx) =>
        tx.insert(shopActions).values(
          (["o1", "x20001"] as const).flatMap((orderId, i) => [
            {
              workspaceId: ws,
              id: `credit_${orderId}`,
              caseId: null,
              orderId,
              kind: "store_credit" as const,
              amountCents: 500 + i,
              lines: [],
            },
            {
              workspaceId: ws,
              id: `sent_${orderId}`,
              caseId: null,
              orderId,
              kind: "replacement" as const,
              amountCents: null,
              lines: [{ lineId: `${orderId}-hat`, quantity: 1 }],
            },
          ]),
        ),
      );
      const orders = (await detail(ws, ask.id))?.orders ?? [];
      expect(orders).toHaveLength(3);
      await withWorkspace(ws, async (tx) => {
        for (const { number, facts } of orders)
          expect(facts).toEqual(await factsOf(tx, "case1", number));
      });
      expect(orders.find((o) => o.number === 10001)?.facts).toEqual({
        status: "delivered",
        refundedCents: 0,
        settled: { "o1-hat": 1 },
        deliveredOn: "2026-12-20",
        storeCreditCents: 500,
        returnLabels: 0,
        misfit: [],
        hidden: false,
      });
    });

    test("hold the one chosen before, however old it is", async () => {
      const numbers = Array.from({ length: 25 }, (_, i) => 20001 + i);
      const { ws, ask } = await byHand("undone", refundHat, {
        message: `About ${numbers.join(", ")}.`,
      });
      await more(ws, numbers);
      const orders = (await detail(ws, ask.id))?.orders ?? [];
      expect(orders).toHaveLength(20);
      expect(orders[0].number).toBe(10001);
    });
  });

  test("a case that a person finished says who chose what, and the reply once it is closed", async () => {
    const { ws, ask } = await undrafted();
    const rows = async () =>
      (
        await withWorkspace(ws, (tx) => story(tx, "case1", approver(ws)))
      )?.entries.map(({ text, quote, details }) => ({ text, quote, details }));
    await answer(ws, approver(ws), ask.id, finish(refundHat));
    const chosen = [
      { text: "Asked: no model is connected" },
      { text: "You chose a refund of $24.00 under 4.1" },
    ];
    expect(await rows()).toEqual(chosen);
    const [{ id }] = (await stored(ws)).proposals;
    await execute(ws, id, undefined, ask.id);
    const out = { text: "Refunded $24.00", quote: refundHat.reply };
    expect(await rows()).toEqual([...chosen, out]);
    // Only the shop's own system sends a ticket under a key.
    await withWorkspace(ws, (tx) =>
      tx.update(cases).set({ idempotencyKey: "k1" }),
    );
    expect((await rows())?.at(-1)).toEqual({
      ...out,
      details: ["Your own system passes this on to the customer."],
    });
  });

  test("what a person changed after stopping it is told with its reply too", async () => {
    const { ws, mine, ask } = await byHand();
    const less = { ...refundHat, amountCents: 1000, reply: "Ten back." };
    await answer(ws, approver(ws), ask.id, {
      choice: "change",
      proposal: less,
      seenHash: mine.hash,
      facts: untouched,
    });
    const chosen = (await stored(ws)).proposals.find((p) => p.id !== mine.id);
    await execute(ws, chosen?.id as string, undefined, ask.id);
    const told = await withWorkspace(ws, (tx) =>
      story(tx, "case1", approver(ws)),
    );
    expect(told?.entries.at(-1)).toMatchObject({
      text: "Refunded $10.00",
      quote: "Ten back.",
    });
  });

  test("a draft of the crew's that a person changed is told without its reply", async () => {
    const { ws, mine, ask } = await changedDraft();
    await answer(ws, approver(ws), ask.id, {
      choice: "approve",
      proposalHash: mine.hash,
    });
    await execute(ws, mine.id, undefined, ask.id);
    const told = await withWorkspace(ws, (tx) =>
      story(tx, "case1", approver(ws)),
    );
    expect(told?.entries.at(-1)).toMatchObject({
      text: "Refunded $10.00",
      quote: undefined,
    });
  });

  test("the heading over a proposal is true whoever made it", async () => {
    const heading = async ({ ws, ask }: { ws: string; ask: { id: string } }) =>
      withWorkspace(ws, async (tx) => {
        const detail = await askDetail(tx, ask.id, true);
        return detail && headingOf(detail);
      });
    expect(await heading(await waiting())).toBe("What I\u2019d do");
    expect(await heading(await byHand("undone"))).toBe("What was stopped");
    expect(await heading(await changedDraft())).toBe("What was stopped");
    expect(await heading(await byHand("unable"))).toBe("What was tried");
    expect(await heading(await byHand("over_limit"))).toBe("What was chosen");
  });

  test("without a model it says no more than that", async () => {
    const { ws, ask } = await undrafted();
    const detail = await withWorkspace(ws, (tx) => askDetail(tx, ask.id));
    expect(detail && askWords(detail).why).toEqual([
      "I can't go on without one.",
    ]);
  });

  test("a shop that was never asked anything says so", async () => {
    const ws = await shop();
    expect(await withWorkspace(ws, (tx) => everAsked(tx))).toBe(false);
  });
});

/** An approval inside its five seconds, in a shop that has used all its undos. */
async function noUndosLeft() {
  const { ws, p, ask } = await waiting();
  await answer(ws, approver(ws), ask.id, {
    choice: "approve",
    proposalHash: p.hash,
  });
  // As that many rounds of approve and undo leave them.
  await withWorkspace(ws, (tx) =>
    tx.insert(caseEvents).values(
      Array.from({ length: 20 }, (_, i) => ({
        workspaceId: ws,
        caseId: "case1",
        seq: 1000 + i,
        kind: "undo" as const,
        data: { askId: `earlier_${i}`, userId: "u1" },
      })),
    ),
  );
  const undo = (member: Member, askId = ask.id) =>
    withWorkspace(ws, (tx) => undoDecision(tx, member, askId));
  const events = () => withWorkspace(ws, (tx) => tx.$count(caseEvents));
  return { ws, p, ask, undo, events };
}

test("the 21st undo is refused, and the approval goes out", async () => {
  const { ws, p, ask, undo, events } = await noUndosLeft();
  const guest: Member = { ...approver(ws), guest: true };
  const before = await events();
  expect(await undo(guest)).toBe("forbidden");
  expect(await events()).toBe(before);
  expect(await execute(ws, p.id, undefined, ask.id)).toBe("done");
});

test("a real shop has no such cap on undos", async () => {
  const { ws, undo } = await noUndosLeft();
  expect(await undo(approver(ws))).toBe("undone");
  // Asked again, a guest hears what happened, not that there is no room.
  expect(await undo({ ...approver(ws), guest: true })).toBe("undone");
});
