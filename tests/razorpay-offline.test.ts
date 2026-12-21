import { describe, expect, test } from "vitest";
import { withWorkspace } from "@/db/client";
import { executions, shopOrders } from "@/db/schema";
import { type Proposal, saveProposal } from "@/shop/actions";
import { execute } from "@/shop/executor";
import { razorpayProvider } from "@/shop/razorpay";
import { shop } from "./helpers/shop";

// Empty keys: any call to Razorpay would throw, so these prove none is made.
const offline = () => razorpayProvider({ keyId: "", keySecret: "" });

const proposal = (p: Partial<Proposal>): Proposal => ({
  action: "refund",
  orderNumber: 10001,
  lines: [{ lineId: "o1-hat", quantity: 1 }],
  amountCents: 2400,
  clauses: ["4.1"],
  reply: "Done.",
  ...p,
});

// The first attempt dies at the executor (a pending row), so the retry looks up first.
const retried = async (p: Proposal, paid = false) => {
  const ws = await shop();
  if (paid)
    await withWorkspace(ws, (tx) =>
      tx.update(shopOrders).set({ paymentRef: "pay_x" }),
    );
  const { id } = await withWorkspace(ws, (tx) =>
    saveProposal(tx, "case1", p, "agent"),
  );
  await withWorkspace(ws, (tx) =>
    tx.insert(executions).values({
      workspaceId: ws,
      id: "exe_1",
      proposalId: id,
      state: "pending",
    }),
  );
  return { ws, id };
};

describe.concurrent("razorpayProvider never asks Razorpay when it cannot have acted", () => {
  test("a retried reply is done", async () => {
    const { ws, id } = await retried(
      proposal({
        action: "reply_only",
        orderNumber: null,
        lines: [],
        amountCents: null,
      }),
    );
    expect(await execute(ws, id, offline())).toBe("done");
  });

  test("a retried store credit on a paid order is done", async () => {
    const { ws, id } = await retried(
      proposal({ action: "store_credit", lines: [] }),
      true,
    );
    expect(await execute(ws, id, offline())).toBe("done");
  });

  test("a retried store credit on an order without a payment is done", async () => {
    const { ws, id } = await retried(
      proposal({ action: "store_credit", lines: [] }),
    );
    expect(await execute(ws, id, offline())).toBe("done");
  });

  test("a retried refund on an order without a payment is not in doubt: it throws", async () => {
    const { ws, id } = await retried(proposal({}));
    await expect(execute(ws, id, offline())).rejects.toThrow(
      "no Razorpay payment",
    );
    await withWorkspace(ws, async (tx) =>
      expect(await tx.select().from(executions)).toMatchObject([
        { state: "pending" },
      ]),
    );
  });
});
