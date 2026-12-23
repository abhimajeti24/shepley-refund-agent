import { describe, expect, test } from "vitest";
import { readCase } from "@/agent/cases";
import { withWorkspace } from "@/db/client";
import {
  executions,
  shopActions,
  shopOrders,
  workspaceSettings,
} from "@/db/schema";
import { hashProposal, type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import type { Provider } from "@/shop/provider";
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
