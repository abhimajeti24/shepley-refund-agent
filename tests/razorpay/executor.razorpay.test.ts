import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import { executions, proposals, shopActions, shopOrders } from "@/db/schema";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import type { Provider } from "@/shop/provider";
import { razorpayProvider } from "@/shop/razorpay";
import { shop } from "../helpers/shop";

const paymentId = process.env.RAZORPAY_TEST_PAYMENT_ID ?? "";
const auth = `Basic ${Buffer.from(
  `${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`,
).toString("base64")}`;

const refundHat: Proposal = {
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Your refund is on its way.",
};

// A fresh shop whose order 10001 was paid with the test payment.
const proposed = async () => {
  const ws = await shop();
  await withWorkspace(ws, (tx) =>
    tx.update(shopOrders).set({ paymentRef: paymentId }),
  );
  const { id } = await withWorkspace(ws, (tx) =>
    saveProposal(tx, "case1", refundHat, "agent"),
  );
  return { ws, id };
};

/** Razorpay's own record: the refunds on the payment made for one execution. */
const remote = async (key: string) => {
  const r = await fetch(
    `https://api.razorpay.com/v1/payments/${paymentId}/refunds?count=100`,
    { headers: { authorization: auth } },
  );
  const body = (await r.json()) as {
    items: { id: string; notes: { execution_id?: string } | unknown[] }[];
  };
  return body.items.filter(
    (x) => !Array.isArray(x.notes) && x.notes.execution_id === key,
  );
};
const executionOf = (ws: string) =>
  withWorkspace(ws, async (tx) => (await tx.select().from(executions))[0]);

describe.skipIf(
  !process.env.RAZORPAY_KEY_ID ||
    !process.env.RAZORPAY_KEY_SECRET ||
    !process.env.RAZORPAY_TEST_PAYMENT_ID,
)("Razorpay behind the executor", () => {
  test("refunds once at Razorpay, and the refund id is the provider's ref", async () => {
    const { ws, id } = await proposed();
    expect(await execute(ws, id, razorpayProvider())).toBe("done");
    const exe = await executionOf(ws);
    expect(exe.providerRef).toMatch(/^rfnd_/);
    expect(await remote(exe.id)).toMatchObject([{ id: exe.providerRef }]);
  });

  test("run twice at once, it refunds once at Razorpay", async () => {
    const { ws, id } = await proposed();
    const provider = razorpayProvider();
    expect(
      await Promise.all([execute(ws, id, provider), execute(ws, id, provider)]),
    ).toEqual(["done", "done"]);
    expect(await remote((await executionOf(ws)).id)).toHaveLength(1);
  });

  test("dies after Razorpay refunded, before the shop recorded it: the retry refunds nothing more", async () => {
    const { ws, id } = await proposed();
    const real = razorpayProvider();
    const dies: Provider = {
      lookup: real.lookup,
      async apply(tx, key, p) {
        await real.apply(tx, key, p);
        throw new Error("connection lost");
      },
    };
    expect(await execute(ws, id, dies)).toBe("done");
    const exe = await executionOf(ws);
    expect(await remote(exe.id)).toHaveLength(1);
    await withWorkspace(ws, async (tx) => {
      expect(await tx.select().from(shopActions)).toHaveLength(1);
      const [order] = await tx
        .select()
        .from(shopOrders)
        .where(eq(shopOrders.id, "o1"));
      expect(order.refundedCents).toBe(2400);
    });
  });

  /**
   * A row an earlier process left pending: Razorpay refunded, and the process
   * died either with the shop's record committed or with it lost.
   */
  const leftPending = async (recorded: boolean) => {
    const { ws, id } = await proposed();
    const key = `exe_${randomUUID()}`;
    await withWorkspace(ws, (tx) =>
      tx
        .insert(executions)
        .values({ workspaceId: ws, id: key, proposalId: id, state: "pending" }),
    );
    const first = withWorkspace(ws, async (tx) => {
      const [p] = await tx.select().from(proposals).where(eq(proposals.id, id));
      await razorpayProvider().apply(tx, key, p);
      if (!recorded) throw new Error("died");
    });
    if (recorded) await first;
    else await expect(first).rejects.toThrow("died");
    expect((await executionOf(ws)).state).toBe("pending");
    return { ws, id, key };
  };

  test.for([
    ["before the shop's record was kept", false],
    ["before done was written", true],
  ] as const)("a process that died %s: the next one refunds nothing more", async ([
    ,
    recorded,
  ]) => {
    const { ws, id, key } = await leftPending(recorded);
    expect(await execute(ws, id, razorpayProvider())).toBe("done");
    const refunds = await remote(key);
    expect(refunds).toHaveLength(1);
    expect((await executionOf(ws)).providerRef).toBe(refunds[0].id);
    await withWorkspace(ws, async (tx) => {
      expect(await tx.select().from(shopActions)).toHaveLength(1);
      const [order] = await tx
        .select()
        .from(shopOrders)
        .where(eq(shopOrders.id, "o1"));
      expect(order.refundedCents).toBe(2400);
    });
  });

  test("dies before Razorpay was reached: the retry refunds once", async () => {
    const { ws, id } = await proposed();
    const real = razorpayProvider();
    let calls = 0;
    const dies: Provider = {
      lookup: real.lookup,
      async apply(tx, key, p) {
        if (++calls === 1) throw new Error("connection lost");
        return real.apply(tx, key, p);
      },
    };
    await expect(execute(ws, id, dies)).rejects.toThrow("connection lost");
    expect(await execute(ws, id, dies)).toBe("done");
    expect(await remote((await executionOf(ws)).id)).toHaveLength(1);
  });
});
