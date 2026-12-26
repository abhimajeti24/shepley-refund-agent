import { eq } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { executions, proposals, shopActions, shopOrders } from "@/db/schema";
import { isTestKey } from "@/lib/env";
import type { StoredProposal } from "./actions";
import { type Provider, recordInShop } from "./provider";

const api = "https://api.razorpay.com/v1";

type Refund = { id: string; notes?: { execution_id?: string } | unknown[] };

/** Without its id a refund would be recorded as one of the shop's own. */
function idOf({ id }: Refund): string {
  if (typeof id !== "string")
    throw new Error("Razorpay sent a refund with no id");
  return id;
}

/** What Razorpay answered. An error never shows the answer: it may name a person. */
async function answerOf<T>(res: Response, what: string): Promise<T> {
  if (!res.ok) throw new Error(`Razorpay ${what} failed: ${res.status}`);
  try {
    return (await res.json()) as T;
  } catch {
    // The error of json() quotes the beginning of what it could not read.
    throw new Error(`Razorpay ${what} failed: the answer could not be read`);
  }
}

/**
 * Refunds through Razorpay's test mode. The execution id is both the
 * idempotency key and a note on the refund, so a retry can find what an
 * earlier attempt did even after Razorpay forgot the key.
 */
export function razorpayProvider(
  opts: { keyId?: string; keySecret?: string } = {},
): Provider {
  const call = (path: string, init: RequestInit & { idempotency?: string }) => {
    const keyId = opts.keyId ?? process.env.RAZORPAY_KEY_ID;
    const keySecret = opts.keySecret ?? process.env.RAZORPAY_KEY_SECRET;
    if (!keyId || !keySecret) throw new Error("Razorpay keys are not set");
    if (!isTestKey(keyId)) throw new Error("RAZORPAY_KEY_ID is not a test key");
    return fetch(`${api}${path}`, {
      ...init,
      // Not followed: an answer from elsewhere is none. It throws, like a lost
      // connection, and then the executor asks what became of the refund.
      redirect: "error",
      headers: {
        authorization: `Basic ${Buffer.from(`${keyId}:${keySecret}`).toString("base64")}`,
        "content-type": "application/json",
        ...(init.idempotency && { "X-Refund-Idempotency": init.idempotency }),
      },
      signal: AbortSignal.timeout(15_000),
    });
  };
  const paymentOf = async (tx: Tx, p: StoredProposal) => {
    const [order] = await tx
      .select({ paymentRef: shopOrders.paymentRef })
      .from(shopOrders)
      .where(eq(shopOrders.number, p.orderNumber ?? -1));
    return order?.paymentRef ?? null;
  };
  // Only these move money at Razorpay; the rest is the shop's bookkeeping.
  const moves = (p: StoredProposal) =>
    (p.action === "refund" || p.action === "cancel_order") &&
    p.amountCents !== null;

  return {
    async apply(tx, key, p) {
      if (!moves(p)) return recordInShop(tx, key, p);
      const payment = await paymentOf(tx, p);
      if (!payment) throw new Error("The order has no Razorpay payment");
      const res = await call(
        `/payments/${encodeURIComponent(payment)}/refund`,
        {
          method: "POST",
          idempotency: key,
          // Exactly these fields, so a retry sends the same bytes.
          // ponytail: one currency on test fixtures; currencies arrive with real shops in Phase 5
          body: JSON.stringify({
            amount: p.amountCents,
            notes: { execution_id: key, case_id: p.caseId },
          }),
        },
      );
      const refund = await answerOf<Refund>(res, "refund");
      return recordInShop(tx, key, p, idOf(refund));
    },

    async lookup(tx, key) {
      const [mine] = await tx
        .select({ id: shopActions.id })
        .from(shopActions)
        .where(eq(shopActions.executionId, key));
      if (mine) return { ref: mine.id };

      const [row] = await tx
        .select({ p: proposals })
        .from(executions)
        .innerJoin(proposals, eq(proposals.id, executions.proposalId))
        .where(eq(executions.id, key));
      if (!row) return null;
      const p: StoredProposal = row.p;
      // Razorpay cannot have acted without a refund to make and a payment to take it from.
      if (!moves(p)) return null;
      const payment = await paymentOf(tx, p);
      if (!payment) return null;
      const res = await call(
        `/payments/${encodeURIComponent(payment)}/refunds?count=100`,
        { method: "GET" },
      );
      // ponytail: the newest 100 refunds on one payment; a payment refunded more often needs paging
      const { items } = await answerOf<{ items: Refund[] }>(res, "lookup");
      const found = items.find(
        (r) => !Array.isArray(r.notes) && r.notes?.execution_id === key,
      );
      return found ? recordInShop(tx, key, p, idOf(found)) : null;
    },
  };
}
