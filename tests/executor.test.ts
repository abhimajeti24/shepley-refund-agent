import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { readCase } from "@/agent/cases";
import { decide, factsOf, openAsk, undoDecision } from "@/asks/asks";
import type { Member } from "@/auth/guard";
import { withWorkspace } from "@/db/client";
import {
  cases,
  executions,
  proposals,
  shopActions,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  workspaceSettings,
} from "@/db/schema";
import { atVolume } from "@/gate/gate";
import { currentLimits } from "@/gate/limits";
import { hashProposal, type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { type Provider, sampleShopProvider } from "@/shop/provider";
import { setStopped } from "@/shop/stop";
import { owner } from "./helpers/db";
import { shop } from "./helpers/shop";

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};
const proposed = async (p: Proposal = refundHat) => {
  const ws = await shop();
  const { id } = await withWorkspace(ws, (tx) =>
    saveProposal(tx, "case1", p, "agent"),
  );
  return { ws, id };
};
const look = (ws: string) =>
  withWorkspace(ws, async (tx) => ({
    refunded: (await tx.select().from(shopOrders)).find((o) => o.id === "o1")
      ?.refundedCents,
    actions: await tx.select().from(shopActions),
    executions: await tx.select().from(executions),
    case: await readCase(tx, "case1"),
  }));

/** Stands in for a payment provider: it keeps its own record of what it did. */
const outside = (
  apply: (did: Map<string, string>, key: string) => Promise<string>,
  lookup = async (did: Map<string, string>, key: string) => did.get(key),
) => {
  const did = new Map<string, string>();
  let applied = 0;
  const provider: Provider = {
    async apply(_tx, key) {
      applied++;
      return { ref: await apply(did, key) };
    },
    async lookup(_tx, key) {
      const ref = await lookup(did, key);
      return ref ? { ref } : null;
    },
  };
  return { provider, did, applied: () => applied };
};

describe.concurrent("carrying out a proposal", () => {
  test("carries out an approved proposal once", async () => {
    const { ws, id } = await proposed();
    expect(await execute(ws, id)).toBe("done");
    const after = await look(ws);
    expect(after.refunded).toBe(2400);
    expect(after.actions).toHaveLength(1);
    expect(after.executions).toMatchObject([
      {
        proposalId: id,
        state: "done",
        providerRef: after.actions[0].id,
      },
    ]);
    expect(after.actions[0].executionId).toBe(after.executions[0].id);
    expect(after.case).toMatchObject({
      state: "closed",
      reply: "Your refund is on its way.",
      action: { kind: "refund", amountCents: 2400 },
    });
  });

  test("run twice, it refunds once", async () => {
    const { ws, id } = await proposed();
    expect(await Promise.all([execute(ws, id), execute(ws, id)])).toEqual([
      "done",
      "done",
    ]);
    expect(await execute(ws, id)).toBe("done");
    const after = await look(ws);
    expect(after.refunded).toBe(2400);
    expect(after.actions).toHaveLength(1);
    expect(after.executions).toHaveLength(1);
  });

  test("a cancellation counts as one money action, with all of its money", async () => {
    const ws = await shop({ status: "processing" });
    const cancelIt: Proposal = {
      ...refundHat,
      action: "cancel_order",
      lines: [],
      amountCents: 10200,
    };
    const { id } = await withWorkspace(ws, (tx) =>
      saveProposal(tx, "case1", cancelIt, "agent"),
    );
    expect(await execute(ws, id)).toBe("done");
    const past = (customerActions90d: number, workspaceDailyCents: number) =>
      withWorkspace(ws, async (tx) => {
        const limits = await currentLimits(tx);
        const [c] = await tx.select().from(cases).where(eq(cases.id, "case1"));
        const volume = { customerActions90d, workspaceDailyCents };
        const now = new Date();
        return atVolume(tx, { ...limits, volume }, c.customerId, now, "USD");
      });
    expect(await past(2, 10201)).toBeNull();
    expect(await past(1, 10201)).toMatchObject({ rule: "volume" });
    expect(await past(2, 10200)).toMatchObject({ rule: "volume" });
  });

  test("another attempt acted first: it is done, not refused", async () => {
    const { ws, id } = await proposed();
    // What the slower of two attempts meets: the refund is in the shop's books.
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 10200 }),
    );
    const fake = outside(
      async () => "re_second",
      async () => "re_first",
    );
    expect(await execute(ws, id, fake.provider)).toBe("done");
    expect(fake.applied()).toBe(0);
    expect((await look(ws)).executions).toMatchObject([
      { state: "done", providerRef: "re_first" },
    ]);
  });

  test("dies after the provider acted, the retry finds it and does not act again", async () => {
    const { ws, id } = await proposed();
    const fake = outside(async (did, key) => {
      did.set(key, "re_1");
      throw new Error("connection lost");
    });
    expect(await execute(ws, id, fake.provider)).toBe("done");
    expect(await execute(ws, id, fake.provider)).toBe("done");
    expect(fake.applied()).toBe(1);
    const after = await look(ws);
    expect(after.executions).toMatchObject([
      { state: "done", providerRef: "re_1" },
    ]);
    expect(after.case.state).toBe("closed");
  });

  test("dies before the provider acted, the retry acts", async () => {
    const { ws, id } = await proposed();
    let calls = 0;
    const fake = outside(async (did, key) => {
      if (++calls === 1) throw new Error("connection lost");
      did.set(key, "re_2");
      return "re_2";
    });
    await expect(execute(ws, id, fake.provider)).rejects.toThrow(
      "connection lost",
    );
    expect((await look(ws)).executions).toMatchObject([{ state: "pending" }]);
    expect(await execute(ws, id, fake.provider)).toBe("done");
    expect(fake.did.size).toBe(1);
    expect((await look(ws)).executions).toMatchObject([
      { state: "done", providerRef: "re_2" },
    ]);
  });

  test("cannot tell: in_doubt, and nothing more is tried", async () => {
    const { ws, id } = await proposed();
    const fake = outside(
      async () => {
        throw new Error("connection lost");
      },
      async () => {
        throw new Error("still lost");
      },
    );
    expect(await execute(ws, id, fake.provider)).toBe("in_doubt");
    expect(await execute(ws, id, fake.provider)).toBe("in_doubt");
    expect(fake.applied()).toBe(1);
    const after = await look(ws);
    expect(after.executions).toMatchObject([{ state: "in_doubt" }]);
    expect(after.case.state).toBe("in_doubt");
  });

  test("a paused workspace carries out nothing, and says it is paused", async () => {
    const { ws, id } = await proposed();
    await withWorkspace(ws, (tx) =>
      tx.insert(workspaceSettings).values({ workspaceId: ws, paused: true }),
    );
    expect(await execute(ws, id)).toBe("paused");
    const after = await look(ws);
    expect(after.refunded).toBe(0);
    expect(after.actions).toEqual([]);
    expect(after.case.state).toBe("working");
  });

  test("what became impossible since it was proposed is refused", async () => {
    const { ws, id } = await proposed();
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 10200 }),
    );
    expect(await execute(ws, id)).toBe("refused");
    const after = await look(ws);
    expect(after.actions).toEqual([]);
    expect(after.executions).toMatchObject([{ state: "refused" }]);
  });

  test("a reply carries out nothing in the shop and closes the case", async () => {
    const { ws, id } = await proposed({
      ...refundHat,
      action: "reply_only",
      orderNumber: null,
      lines: [],
      amountCents: null,
      reply: "Here is how it works.",
    });
    expect(await execute(ws, id)).toBe("done");
    const after = await look(ws);
    expect(after.actions).toEqual([]);
    expect(after.case).toMatchObject({
      state: "closed",
      reply: "Here is how it works.",
    });
  });
});

const approver = (workspaceId: string): Member => ({
  userId: "u1",
  workspaceId,
  role: "approver",
});
/** Puts a proposal to a person, who approves it. */
const approved = (ws: string, proposalId: string, caseId = "case1") =>
  withWorkspace(ws, async (tx) => {
    const [p] = await tx
      .select()
      .from(proposals)
      .where(eq(proposals.id, proposalId));
    const { id } = await openAsk(tx, {
      caseId,
      proposalId,
      rule: "over_limit",
      question: "Go ahead?",
      found: [],
      wouldDo: "",
    });
    expect(
      await decide(tx, approver(ws), id, {
        choice: "approve",
        proposalHash: p.hash,
      }),
    ).toEqual({ ok: true });
    return id;
  });
/** case1 with a refund of the hat that a person approved. */
const waitsToGoOut = async (p?: Proposal) => {
  const { ws, id } = await proposed(p);
  return { ws, id, askId: await approved(ws, id) };
};
/** Another ticket settles a stove on the same order, with room left for the hat. */
const meanwhile = (ws: string, kind: "refund" | "store_credit" = "refund") =>
  withWorkspace(ws, async (tx) => {
    await tx.insert(shopActions).values({
      workspaceId: ws,
      id: "act_other",
      caseId: null,
      orderId: "o1",
      kind,
      amountCents: 3900,
      lines: kind === "refund" ? [{ lineId: "o1-stove", quantity: 1 }] : [],
    });
    if (kind === "refund")
      await tx
        .update(shopOrders)
        .set({ refundedCents: 3900 })
        .where(eq(shopOrders.id, "o1"));
  });
const own = (actions: { caseId: string | null }[]) =>
  actions.filter((a) => a.caseId !== null);

describe.concurrent("the order changed since the action was allowed", () => {
  test.each([
    "refund",
    "store_credit",
  ] as const)("a person approved it, then a %s went out on another ticket: nothing is carried out", async (kind) => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws, kind);
    expect(await execute(ws, id, undefined, askId)).toBe("changed");
    const after = await look(ws);
    expect(own(after.actions)).toEqual([]);
    expect(after.refunded).toBe(kind === "refund" ? 3900 : 0);
    expect(after.executions).toMatchObject([
      { proposalId: id, state: "undone" },
    ]);
    expect(after.case).toMatchObject({ state: "working", reply: null });
  });

  test("the same for what the gate let through alone", async () => {
    const { ws, id } = await proposed();
    const facts = await withWorkspace(ws, (tx) => factsOf(tx, "case1", 10001));
    await meanwhile(ws);
    expect(await execute(ws, id, undefined, null, facts)).toBe("changed");
    expect(own((await look(ws)).actions)).toEqual([]);
  });

  test("two return labels for one order: the second is not sent", async () => {
    const { ws, id, askId } = await waitsToGoOut({
      ...refundHat,
      action: "return_label",
      amountCents: null,
    });
    await withWorkspace(ws, (tx) =>
      tx.insert(shopActions).values({
        workspaceId: ws,
        id: "act_other",
        caseId: null,
        orderId: "o1",
        kind: "return_label",
        lines: refundHat.lines,
      }),
    );
    expect(await execute(ws, id, undefined, askId)).toBe("changed");
    expect(own((await look(ws)).actions)).toEqual([]);
  });

  test("and it goes out when nothing changed", async () => {
    const { ws, id } = await proposed();
    const facts = await withWorkspace(ws, (tx) => factsOf(tx, "case1", 10001));
    expect(await execute(ws, id, undefined, null, facts)).toBe("done");
    const approvedOne = await waitsToGoOut();
    expect(
      await execute(
        approvedOne.ws,
        approvedOne.id,
        undefined,
        approvedOne.askId,
      ),
    ).toBe("done");
  });

  test("two at the same moment: one goes out, the other sees it", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    const stove: Proposal = {
      ...refundHat,
      lines: [{ lineId: "o1-stove", quantity: 1 }],
      amountCents: 3900,
    };
    const second = await withWorkspace(ws, async (tx) => {
      await tx.insert(cases).values({
        workspaceId: ws,
        id: "case2",
        customerId: "c1",
        fromEmail: "c1@example.com",
        subject: "Help",
        message: "Please help.",
        state: "working",
      });
      return saveProposal(tx, "case2", stove, "agent");
    });
    const secondAsk = await approved(ws, second.id, "case2");
    const both = await Promise.all([
      execute(ws, id, undefined, askId),
      execute(ws, second.id, undefined, secondAsk),
    ]);
    expect([...both].sort()).toEqual(["changed", "done"]);
    expect((await look(ws)).actions).toHaveLength(1);
  });

  test("there is no room left either: the change is still what is told", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 10200 }),
    );
    expect(await execute(ws, id, undefined, askId)).toBe("changed");
  });

  test("the step is done once more: it says the same and does not act, whatever the order is by then", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 100 }),
    );
    expect(await execute(ws, id, undefined, askId)).toBe("changed");
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 0 }),
    );
    expect(await execute(ws, id, undefined, askId)).toBe("changed");
    expect((await look(ws)).actions).toEqual([]);
  });

  test("approved again with the change in sight, it goes out once", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const again = await approved(ws, id);
    expect(
      await Promise.all([
        execute(ws, id, undefined, again),
        execute(ws, id, undefined, again),
      ]),
    ).toEqual(["done", "done"]);
    const after = await look(ws);
    expect(own(after.actions)).toHaveLength(1);
    expect(after.refunded).toBe(3900 + 2400);
    expect(after.executions).toMatchObject([{ state: "done" }]);
  });

  test("changed once more after the second yes: it asks again, and the third yes counts too", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const second = await approved(ws, id);
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ refundedCents: 4000 }),
    );
    expect(await execute(ws, id, undefined, second)).toBe("changed");
    expect(await execute(ws, id, undefined, second)).toBe("changed");
    expect(await execute(ws, id, undefined, await approved(ws, id))).toBe(
      "done",
    );
  });

  test("what the shop refused can be approved again once it is possible", async () => {
    const { ws, id } = await proposed();
    const refunded = (refundedCents: number) =>
      withWorkspace(ws, (tx) => tx.update(shopOrders).set({ refundedCents }));
    await refunded(10200);
    expect(await execute(ws, id)).toBe("refused");
    await refunded(0);
    const askId = await approved(ws, id);
    expect(await execute(ws, id, undefined, askId)).toBe("done");
    expect((await look(ws)).refunded).toBe(2400);
  });

  test("approved again, and the process dies before the shop acted: the retry acts once", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const again = await approved(ws, id);
    let tries = 0;
    const fake = outside(async (did, key) => {
      if (++tries === 1) throw new Error("connection lost");
      did.set(key, "re_1");
      return "re_1";
    });
    await expect(execute(ws, id, fake.provider, again)).rejects.toThrow(
      "connection lost",
    );
    expect(await execute(ws, id, fake.provider, again)).toBe("done");
    expect(fake.did.size).toBe(1);
  });

  test("approved again, but the first try reached the shop after all: it is found, not done twice", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    const fake = outside(async () => "re_second");
    expect(await execute(ws, id, fake.provider, askId)).toBe("changed");
    const [{ id: key }] = (await look(ws)).executions;
    fake.did.set(key, "re_first");
    const again = await approved(ws, id);
    expect(await execute(ws, id, fake.provider, again)).toBe("done");
    expect(fake.applied()).toBe(0);
  });

  test("the shop acted and nobody heard: the retry finds it, though the order now differs", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    // What a process that died after the shop acted leaves behind.
    await withWorkspace(ws, async (tx) => {
      await tx.insert(executions).values({
        workspaceId: ws,
        id: "exe_begun",
        proposalId: id,
        state: "pending",
      });
      const [p] = await tx.select().from(proposals);
      await sampleShopProvider.apply(tx, "exe_begun", p);
    });
    expect(await execute(ws, id, undefined, askId)).toBe("done");
    const after = await look(ws);
    expect(after.refunded).toBe(2400);
    expect(after.actions).toHaveLength(1);
    expect(after.case.state).toBe("closed");
  });

  test("another attempt acted since the claim: it is done, not changed", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    const fake = outside(
      async () => "re_second",
      async () => "re_first",
    );
    expect(await execute(ws, id, fake.provider, askId)).toBe("done");
    expect(fake.applied()).toBe(0);
  });

  test("approved again, then undone: nothing goes out", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const again = await approved(ws, id);
    const undo = () =>
      withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), again));
    expect(await undo()).toBe("undone");
    expect(await execute(ws, id, undefined, again)).toBe("undone");
    expect(own((await look(ws)).actions)).toEqual([]);
  });

  test("approved again, an undo of the first yes is too late: the second one's goes out", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const again = await approved(ws, id);
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId)),
    ).toBe("too_late");
    expect(await execute(ws, id, undefined, again)).toBe("done");
  });

  test("not sent, and not asked again yet: an undo says it is stopped", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), askId)),
    ).toBe("undone");
  });

  test("approved again while runs are stopped: it can still be undone, and goes out on resume", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const again = await approved(ws, id);
    const stop = (paused: boolean) =>
      withWorkspace(ws, (tx) =>
        setStopped(tx, { ...approver(ws), role: "admin" }, paused),
      );
    await stop(true);
    expect(await execute(ws, id, undefined, again)).toBe("paused");
    expect((await look(ws)).executions).toMatchObject([{ state: "undone" }]);
    await stop(false);
    expect(await execute(ws, id, undefined, again)).toBe("done");
    expect(
      await withWorkspace(ws, (tx) => undoDecision(tx, approver(ws), again)),
    ).toBe("too_late");
  });

  test("approved again, but another action of the case has begun: refused", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await meanwhile(ws);
    await execute(ws, id, undefined, askId);
    const again = await approved(ws, id);
    await withWorkspace(ws, async (tx) => {
      const other = await saveProposal(
        tx,
        "case1",
        { ...refundHat, amountCents: 1000 },
        "u1",
      );
      await tx.insert(executions).values({
        workspaceId: ws,
        id: "exe_other",
        proposalId: other.id,
        state: "pending",
      });
    });
    expect(await execute(ws, id, undefined, again)).toBe("refused");
    expect(own((await look(ws)).actions)).toEqual([]);
  });

  test("a decision from before facts were kept goes out as it did", async () => {
    const { ws, id, askId } = await waitsToGoOut();
    await owner.query(
      "update case_events set data = data - 'facts' where workspace_id = $1 and kind = 'decision'",
      [ws],
    );
    await meanwhile(ws);
    expect(await execute(ws, id, undefined, askId)).toBe("done");
  });

  test("a reply is not held to the order it names", async () => {
    const { ws, id, askId } = await waitsToGoOut({
      ...refundHat,
      action: "reply_only",
      lines: [],
      amountCents: null,
    });
    await meanwhile(ws);
    expect(await execute(ws, id, undefined, askId)).toBe("done");
  });
});

/**
 * Ten tickets, each about an order of its own with one hat, and what the gate
 * let through on each when nothing had gone out yet.
 */
async function tenAllowed(customers: "one" | "ten", cents = 2400) {
  const ws = await shop();
  const each = Array.from({ length: 10 }, (_, i) => {
    const customerId = customers === "one" ? "c1" : `many${i}`;
    const email = `${customerId}@example.com`;
    return { id: `many${i}`, number: 20_000 + i, customerId, email };
  });
  const now = new Date();
  const allowed = await withWorkspace(ws, async (tx) => {
    if (customers === "ten")
      await tx.insert(shopCustomers).values(
        each.map(({ customerId: id, email }) => ({
          workspaceId: ws,
          id,
          name: id,
          email,
          createdAt: now,
        })),
      );
    await tx.insert(shopOrders).values(
      each.map(({ id, number, customerId }) => ({
        workspaceId: ws,
        id,
        number,
        customerId,
        status: "delivered" as const,
        totalCents: cents,
        cardLast4: "4242",
        orderedAt: now,
      })),
    );
    await tx.insert(shopOrderLines).values(
      each.map(({ id }) => ({
        workspaceId: ws,
        id: `${id}-hat`,
        orderId: id,
        productId: "hat",
        quantity: 1,
        unitCents: cents,
      })),
    );
    await tx.insert(cases).values(
      each.map(({ id, customerId, email }) => ({
        workspaceId: ws,
        id,
        customerId,
        fromEmail: email,
        subject: "Help",
        message: "Please help.",
        state: "working" as const,
      })),
    );
    const made = [];
    for (const { id: caseId, number } of each) {
      const { id } = await saveProposal(
        tx,
        caseId,
        {
          ...refundHat,
          orderNumber: number,
          lines: [{ lineId: `${caseId}-hat`, quantity: 1 }],
          amountCents: cents,
        },
        "agent",
      );
      made.push({ id, caseId, facts: await factsOf(tx, caseId, number) });
    }
    return made;
  });
  return { ws, allowed };
}

// Ten at once share five connections, and wait for each other on purpose.
describe.concurrent(
  "many let through at the same moment",
  { timeout: 60_000 },
  () => {
    test.each([
      ["three money actions for one customer", "one", 2400, 3],
      ["$500 a day for the shop", "ten", 10_000, 5],
    ] as const)("no more than %s go out", async (_, customers, cents, most) => {
      const { ws, allowed } = await tenAllowed(customers, cents);
      const ended = await Promise.all(
        allowed.map(({ id, facts }) => execute(ws, id, undefined, null, facts)),
      );
      expect(ended.filter((e) => e === "done")).toHaveLength(most);
      expect(ended.filter((e) => e === "refused")).toHaveLength(10 - most);
      const { actions } = await look(ws);
      expect(actions).toHaveLength(most);
    });

    test("one that was held back goes out once a person approves it, past the limit", async () => {
      const { ws, allowed } = await tenAllowed("one");
      const ended = await Promise.all(
        allowed.map(({ id, facts }) => execute(ws, id, undefined, null, facts)),
      );
      const { id, caseId, facts } = allowed[ended.indexOf("refused")];
      // Tried again without a person it stays where it is.
      expect(await execute(ws, id, undefined, null, facts)).toBe("refused");
      const askId = await approved(ws, id, caseId);
      expect(await execute(ws, id, undefined, askId)).toBe("done");
      expect((await look(ws)).actions).toHaveLength(4);
    });
  },
);

describe("a proposal", () => {
  test("is stored with the hash of exactly what it would do", async () => {
    const { ws, id } = await proposed();
    const reordered = Object.fromEntries(
      Object.entries(refundHat).reverse(),
    ) as Proposal;
    expect(hashProposal(reordered)).toBe(hashProposal(refundHat));
    expect(hashProposal({ ...refundHat, amountCents: 2401 })).not.toBe(
      hashProposal(refundHat),
    );
    const { executions: none } = await look(ws);
    expect(none).toEqual([]);
    const saved = await withWorkspace(ws, (tx) =>
      saveProposal(tx, "case1", refundHat, "agent"),
    );
    expect(saved.id).not.toBe(id);
    expect(saved.hash).toBe(hashProposal(refundHat));
  });
});
