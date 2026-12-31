import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { z } from "zod";
import type { Currency } from "@/shop/store";
import {
  cancel,
  look,
  notCancellable,
  noteOf,
  paymentOf,
  refund,
} from "@/shopify/act";
import type { Ask } from "@/shopify/calls";
import { amountOf, idOf, isParcel, rowsOf } from "@/shopify/order";
import {
  ACTED,
  Acted,
  CANCELLATION,
  Cancellation,
  ONE_ORDER,
  OneOrder,
  REFUND,
  Refund,
  type ShopifyOrder,
} from "@/shopify/queries";

// The only part of the tests that changes something in a real store: one refund
// and one cancellation, made by the app's own code. All that can speak against it
// is asked before the first of the two.

/** Whether this run may write. Whatever is neither yes nor no asks nothing. */
export function mayWrite(settings: NodeJS.ProcessEnv): boolean {
  const said = settings.SHOPIFY_TEST_WRITES ?? "";
  if (said && said !== "on")
    throw new Error(
      "SHOPIFY_TEST_WRITES is not on, and not empty either. Nothing was asked.",
    );
  return said === "on";
}

const TESTED = `query Tested($id: ID!) {
  order(id: $id) { test transactions(first: 20) { kind status test } }
}`;
const Tested = z.object({
  order: z
    .object({
      test: z.boolean(),
      transactions: z.array(
        z.object({ kind: z.string(), status: z.string(), test: z.boolean() }),
      ),
    })
    .nullable(),
});

/** How often Shopify is asked what became of a request. At least twice. */
const LOOKS = 12;
const shows: Record<string, string> = {
  done: "there, and its money went back",
  under_way: "there, with its money on the way",
  unfinished: "there, with no money shown yet",
  nothing: "not there yet",
  other: "there, and not as it was sent",
  not_ours: "there, without the note of Shepley",
};

const NEEDS =
  "Nothing was written. This needs two orders of the last 60 days that were paid at the store's checkout with Shopify's test payment, and that nobody refunded or cancelled. One of them must not have been sent.";

export async function tryWrites(
  ask: Ask,
  orders: ShopifyOrder[],
  shop: { currency: Currency; taxesIncluded: boolean },
  say: (line: string) => void,
  wait: number,
) {
  const fit: ShopifyOrder[] = [];
  for (const order of orders) {
    const { misfit, refundedCents } = rowsOf(order, shop).order;
    // A cancelled one has its money back, or that is a misfit.
    if (misfit || refundedCents || order.refunds.length) continue;
    const { order: seen } = await ask(TESTED, { id: order.id }, Tested);
    const paid = seen?.transactions.filter(
      (t) => ["SALE", "CAPTURE"].includes(t.kind) && t.status === "SUCCESS",
    );
    if (seen?.test && paid?.every((t) => t.test)) fit.push(order);
  }
  const unsent = (o: ShopifyOrder) => !o.fulfillments.some(isParcel);
  const second = fit.find(unsent);
  const others = fit.filter((o) => o !== second);
  // One that was sent, if there is one: the next run can still cancel the rest.
  const first = others.find((o) => !unsent(o)) ?? others[0];
  if (!first || !second) {
    const is = "The one to cancel is there. The one to refund is missing.";
    const not = "The one to refund is there. The one to cancel is missing.";
    throw new Error(
      `${NEEDS} ${second ? is : first ? not : "Both are missing."}`,
    );
  }

  /** What may have happened by now, for whoever reads that it failed. */
  let left = "Nothing was written.";
  const fail = (why: string) => new Error(`${why} ${left}`);
  /** The app's `ask`, which also keeps the ids of the refunds that were made. */
  const made: (string | undefined)[] = [];
  const asked: Ask = async (query, variables, shape) => {
    const answer = await ask(query, variables, shape).catch((e: Error) => {
      throw fail(`${e.message}.`);
    });
    if (query === REFUND)
      made.push(Refund.parse(answer).refundCreate.refund?.id);
    return answer;
  };
  /** Looks at least twice, until it is done. */
  async function follow(
    what: string,
    number: number,
    began: number,
    lookNow: () => ReturnType<typeof look>,
  ) {
    let last = "";
    for (let looks = 1; looks <= LOOKS; looks++) {
      if (looks > 1) await pause(wait);
      const found = await lookNow();
      const state = typeof found === "object" ? "done" : found;
      if (looks < 3 || state !== last)
        say(
          `The ${what}, ${seconds(Date.now() - began)} after the request: ${shows[state]}.`,
        );
      last = state;
      if (looks > 1 && state === "done") return null;
    }
    return `The ${what} of order ${number} was not done after ${LOOKS} looks.`;
  }

  const { lines } = rowsOf(first, shop);
  const line = { lineId: lines[0].id, quantity: 1 };
  const amountCents = lines[0].unitCents;
  const [firstId, secondId] = [idOf(first.id), idOf(second.id)];
  const total = rowsOf(second, shop).order.totalCents;
  const payment = await paymentOf(asked, firstId);
  if (!payment)
    throw fail(`Shopify shows no single payment for order ${first.number}.`);
  const why = await notCancellable(asked, secondId, total);
  if (why) throw fail(`Order ${second.number} can't be cancelled now. ${why}`);
  say(
    `Now it writes. It refunds one item of order ${first.number}, for ${amountOf(amountCents)} ${shop.currency}, and cancels order ${second.number}, for ${amountOf(total)} ${shop.currency}.`,
  );

  left = `Order ${first.number} may have one item refunded now. Look at it in Shopify.`;
  const refundId = `exe_${randomUUID()}`;
  const sentAt = Date.now();
  const request = () =>
    refund(asked, {
      orderId: firstId,
      payment,
      lines: [line],
      amountCents,
      executionId: refundId,
      key: `${refundId}:${sentAt}`,
    });
  if ((await request()) !== "sent")
    throw fail("Shopify refused the refund. Its words are not shown here.");
  const notDone = await follow("refund", first.number, sentAt, () =>
    look(asked, firstId, refundId, {
      action: "refund",
      lines: [line],
      amountCents,
    }),
  );
  const refunds = async () =>
    (await asked(ACTED, { id: first.id }, Acted)).order?.refunds ?? [];
  const ours = (await refunds()).find(({ id }) => id === made[0]);
  if (ours) {
    say(
      ours.note === noteOf(refundId)
        ? "The note on the refund came back exactly as it was sent."
        : "The note on the refund did not come back as it was sent. So Shepley cannot find its own refund.",
    );
    say(
      `Shopify's time of the refund minus our time of the request: ${seconds(Date.parse(ours.processedAt) - sentAt)}.`,
    );
  }
  if (notDone) throw fail(notDone);
  left = `Order ${first.number} has one item refunded, and a second one may be refunded now. Look at it in Shopify.`;
  const again = await request();
  const count = (await refunds()).length;
  const has = `${count} ${count === 1 ? "refund" : "refunds"}`;
  say(
    `The same request with the same key again: Shopify ${again !== "sent" ? "refused it" : made[1] === made[0] ? "gave the same refund" : "made another refund"}. The order has ${has} now.`,
  );

  const refunded = count === 1 ? "one item refunded" : has;
  left = `Order ${first.number} has ${refunded}, and order ${second.number} may be cancelled now. Look at both in Shopify.`;
  const cancelId = `exe_${randomUUID()}`;
  const cancelledAt = Date.now();
  if ((await cancel(asked, secondId, cancelId)) !== "sent")
    throw fail(
      "Shopify refused the cancellation. Its words are not shown here.",
    );
  const open = await follow("cancellation", second.number, cancelledAt, () =>
    look(asked, secondId, cancelId, {
      action: "cancel_order",
      lines: [],
      amountCents: total,
    }),
  );
  const { order } = await asked(CANCELLATION, { id: second.id }, Cancellation);
  if (order?.cancellation)
    say(
      order.cancellation.staffNote === noteOf(cancelId)
        ? "The note on the cancellation came back exactly as it was sent."
        : "The note on the cancellation did not come back as it was sent. So Shepley cannot find its own cancellation.",
    );
  const after = (await asked(ONE_ORDER, { id: second.id }, OneOrder)).order;
  const now = after && rowsOf(after, shop).order.totalCents;
  say(
    now === null
      ? "Shopify shows the order no more after the cancellation."
      : `The total of the order ${now === total ? "stayed at" : `was ${amountOf(total)}, and is`} ${amountOf(now)} after the cancellation.`,
  );
  if (open) throw fail(open);
  say(
    `Left behind in the store: order ${first.number} with ${refunded}, and order ${second.number} cancelled and refunded. Both hold a note of Shepley. Shopify was told to write to no customer. The next run needs two other orders.`,
  );
}

const seconds = (ms: number) => `${(ms / 1_000).toFixed(1)} seconds`;
