import { sql } from "drizzle-orm";
import { describe, expect, test, vi } from "vitest";
import { readCase } from "@/agent/cases";
import { runTool } from "@/agent/tools";
import { shopActions, shopOrders } from "@/db/schema";
import type { Proposal } from "@/shop/actions";
import { look, noteOf } from "@/shopify/act";
import { copyFor } from "@/shopify/copy";
import { amountOf, centsOf } from "@/shopify/order";
import {
  cancelAtShopify,
  giveBack,
  refundAtShopify,
  WORDS,
} from "../e2e/shopify-stand-in";
import { owner } from "./helpers/db";
import type { Order, Store } from "./helpers/in-store";
import { amount, orderAtShopify } from "./helpers/shopify";

const {
  byStaff,
  cancelIt,
  counts,
  packing,
  pastVolume,
  shopify,
  showing,
  stops,
  store,
  until,
} = await vi.hoisted(() => import("./helpers/in-store"));

/** The parcel goes out. */
function sendParcel(order: Order) {
  order.fulfillments = [
    { ...orderAtShopify().fulfillments[0], deliveredAt: null },
  ];
  order.fulfillments[0].displayStatus = "IN_TRANSIT";
  for (const line of order.lineItems.nodes) line.unfulfilledQuantity = 0;
}
/** What the copy says was done, without the ids that are made up on the way. */
const rowsOfActions = (s: Store) =>
  s.in((tx) =>
    tx
      .select({
        kind: shopActions.kind,
        cents: shopActions.amountCents,
        caseId: shopActions.caseId,
        executionId: shopActions.executionId,
      })
      .from(shopActions)
      .orderBy(shopActions.kind, shopActions.amountCents),
  );
const orderInCopy = async (s: Store) => {
  const [o] = await s.in((tx) =>
    tx
      .select({
        status: shopOrders.status,
        refunded: shopOrders.refundedCents,
        misfit: shopOrders.misfit,
      })
      .from(shopOrders),
  );
  return o;
};
const free = { caseId: null, executionId: null };
/** What the crew reads of what was done on the order, as the copy has it now. */
async function readByCrew(s: Store) {
  const read = await s.in((tx) =>
    runTool(tx, s.caseId, "get_order", { orderNumber: 1007 }, new Date()),
  );
  return JSON.parse(read.content).earlierActions.map(
    (a: { kind: string; amountCents: number }) => [a.kind, a.amountCents],
  );
}

describe("a cancellation that a person approved", () => {
  /** Every cancellation that went through once looks like this. */
  async function wentThrough(s: Store, proposalId: string, cents = 14886) {
    const { id } = await s.row(proposalId);
    expect(await s.look()).toMatchObject({
      state: "closed",
      reply: cancelIt.reply,
      executions: ["done"],
      asked: 0,
    });
    // One of ours, with its case. The refund that Shopify made with it has none.
    const rows = await rowsOfActions(s);
    expect(rows.filter((r) => r.caseId || r.executionId)).toEqual([
      { kind: "cancel_order", cents, caseId: s.caseId, executionId: id },
    ]);
    expect(rows).toContainEqual({ kind: "refund", cents, ...free });
    expect(await orderInCopy(s)).toEqual({
      status: "cancelled",
      refunded: 14886,
      misfit: null,
    });
    expect(s.order).toMatchObject({
      cancellation: { staffNote: `Shepley ${id}` },
    });
  }
  const waiting = async () => {
    const s = await store(packing());
    return { s, asked: await s.approved(cancelIt) };
  };
  /** Its first request got nowhere, and was `seconds` ago. */
  async function unheard(seconds = 31) {
    const { s, asked } = await waiting();
    s.it.on.Cancel = ["unheard"];
    await s.later(asked);
    await s.age(asked, seconds);
    s.it.calls = [];
    return { s, asked };
  }
  const nothingSent = async (s: Store, proposalId: string) => {
    expect(s.it.calls).not.toContain("Cancel");
    expect(s.it.cancels).toEqual([]);
    expect((await s.row(proposalId))?.sentAt ?? null).toBeNull();
  };

  test("goes out with a full refund and its note, tells the customer nothing, and closes the case", async () => {
    const { s, asked } = await waiting();
    expect(await s.send(asked)).toBe("done");
    const { id } = await s.row(asked.proposalId);
    expect(s.it.calls).toEqual([
      "Cancellation",
      "Cancel",
      "Cancellation",
      "Sender",
      "OneOrder",
    ]);
    expect(s.it.cancels).toEqual([
      {
        id: "gid://shopify/Order/100700",
        note: `Shepley ${id}`,
        how: "orderId: $id, reason: CUSTOMER, restock: true, notifyCustomer: false, staffNote: $note, refundMethod: { originalPaymentMethodsRefund: true }",
      },
    ]);
    await wentThrough(s, asked.proposalId);
    expect(s.order.refunds).toHaveLength(1);
    // Only run again it asks nobody, and writes nothing more.
    s.it.calls = [];
    expect(await s.send(asked)).toBe("done");
    expect(s.it.calls).toEqual([]);
    await s.copy();
    expect(await rowsOfActions(s)).toHaveLength(2);
  });

  test("two people approve in two tabs, and the step runs twice at once: one request", async () => {
    const s = await store(packing());
    const asked = await s.ask(cancelIt);
    const approve = { choice: "approve", proposalHash: asked.hash } as const;
    const said = await Promise.all([
      s.answer(asked.id, approve),
      s.answer(asked.id, approve),
    ]);
    expect(said.filter((r) => typeof r === "object" && r.ok)).toHaveLength(1);
    s.it.held = ["Cancellation"];
    s.it.calls = [];
    const steps = Promise.allSettled([s.send(asked), s.send(asked)]);
    await until(() =>
      expect(s.it.calls).toEqual(["Cancellation", "Cancellation"]),
    );
    s.it.held = [];
    await steps;
    expect(await s.send(asked)).toBe("done");
    expect(s.it.cancels).toHaveLength(1);
    await wentThrough(s, asked.proposalId);
  });

  test("two steps at once, long after a first request that nobody heard of: cancelled and refunded once", async () => {
    const { s, asked } = await unheard();
    s.it.held = ["Cancel"];
    const steps = Promise.allSettled([s.send(asked), s.send(asked)]);
    await until(() =>
      expect(s.it.calls.filter((c) => c === "Cancel")).toHaveLength(2),
    );
    s.it.held = [];
    await steps;
    expect(await s.send(asked)).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
    await wentThrough(s, asked.proposalId);
  });

  test("the answer is lost, and the step runs again: nothing is sent again", async () => {
    const { s, asked } = await waiting();
    s.it.on = { Cancel: ["lost"], Cancellation: ["yes", 503] };
    await s.later(asked);
    expect(await s.look()).toMatchObject({
      state: "working",
      executions: ["pending"],
      actions: [],
    });
    s.it.calls = [];
    expect(await s.send(asked)).toBe("done");
    expect(s.it.calls).toEqual(["Cancellation", "Sender", "OneOrder"]);
    expect(s.it.cancels).toHaveLength(1);
    await wentThrough(s, asked.proposalId);
  });

  test("the connection breaks before Shopify heard of it: sent again after 30 seconds, with the same words", async () => {
    const { s, asked } = await unheard(28);
    const first = await s.row(asked.proposalId);
    await s.later(asked);
    expect(s.it.calls).toEqual(["Cancellation"]);
    await s.age(asked, 3);
    const { sentAt } = await s.row(asked.proposalId);
    expect(+(first.sentAt ?? 0) - +(sentAt ?? 0)).toBe(3_000);
    expect(await s.send(asked)).toBe("done");
    expect(s.it.cancels).toHaveLength(1);
    expect(s.it.cancels[0].note).toBe(noteOf(first.id));
    expect((await s.row(asked.proposalId)).sentAt).toEqual(sentAt);
    await wentThrough(s, asked.proposalId);
  });

  test("Shopify takes the request, and its job has not begun: nobody says refused or done, until a look finds it", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Job"];
    await s.later(asked);
    // It was looked for four times after the look before the request.
    expect(s.it.calls).toEqual([
      "Cancellation",
      "Cancel",
      ...Array(4).fill("Cancellation"),
    ]);
    expect(await s.row(asked.proposalId)).toMatchObject({
      state: "pending",
      sentAt: expect.any(Date),
    });
    expect(await rowsOfActions(s)).toEqual([]);
    s.it.held = [];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    expect(await s.send(asked)).toBe("done");
    expect(s.it.cancels).toHaveLength(1);
    await wentThrough(s, asked.proposalId);
  });

  test("the job begins only after a second request: cancelled and refunded once", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Job"];
    await s.later(asked);
    await s.age(asked, 31);
    await s.later(asked);
    const [one, two, ...more] = s.it.cancels;
    expect(two).toEqual(one);
    expect(more).toEqual([]);
    s.it.held = [];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    expect(await s.send(asked)).toBe("done");
    expect(s.order.refunds).toHaveLength(1);
    await wentThrough(s, asked.proposalId);
  });

  test("the job begins right after a look found nothing: done, and nothing is sent again", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Job"];
    await s.later(asked);
    await s.age(asked, 31);
    s.it.held = ["Job", "Sender"];
    s.it.calls = [];
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toContain("Sender"));
    s.it.held = ["Sender"];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    s.it.held = [];
    expect(await sending).toBe("done");
    expect(s.it.cancels).toHaveLength(1);
    await wentThrough(s, asked.proposalId);
  });

  test("the job never runs: in doubt on the last try, and nothing more is sent", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Job"];
    await s.later(asked);
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect(await s.look()).toMatchObject({
      state: "in_doubt",
      reply: null,
      executions: ["in_doubt"],
      actions: [],
    });
    expect((await s.row(asked.proposalId)).sentAt).not.toBeNull();
    const { length } = s.it.cancels;
    expect(await s.send(asked)).toBe("in_doubt");
    expect(s.it.cancels).toHaveLength(length);
    s.it.held = [];
  });

  test("nothing is found, and the first request was more than 23 hours ago: in doubt, nothing sent", async () => {
    const { s, asked } = await unheard(23 * 3_600 + 1);
    expect(await s.send(asked)).toBe("in_doubt");
    expect(s.it.calls).toEqual(["Cancellation"]);
    expect(s.order.cancelledAt).toBeNull();
  });

  test("Shopify says no to a second request, as the first went through: done, never refused", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Job"];
    await s.later(asked);
    await s.age(asked, 31);
    s.it.held = ["Job", "Cancel"];
    s.it.calls = [];
    const second = s.send(asked);
    await until(() => expect(s.it.calls).toContain("Cancel"));
    // Ours goes through while the second is on its way.
    s.it.held = ["Cancel"];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    s.it.held = [];
    expect(await second).toBe("done");
    await wentThrough(s, asked.proposalId);
  });

  test("the same, and no look shows it: tried again, then in doubt", async () => {
    const { s, asked } = await unheard();
    s.it.on.Cancel = ["refused", "refused"];
    await s.later(asked);
    expect((await s.row(asked.proposalId)).state).toBe("pending");
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect((await s.row(asked.proposalId)).sentAt).not.toBeNull();
  });

  test("a no to the first request is told in Shopify's words, and approved again it goes out", async () => {
    const { s, asked } = await waiting();
    s.it.on.Cancel = ["refused"];
    expect(await s.send(asked)).toEqual({ refused: `Shopify said: ${WORDS}` });
    expect(await s.row(asked.proposalId)).toMatchObject({
      state: "refused",
      sentAt: null,
    });
    expect(await s.look()).toMatchObject({ state: "working", actions: [] });
    expect(await s.send(asked)).toBe("refused");
    expect(s.it.cancels).toHaveLength(1);
    const again = await s.yes(await s.askAgain(asked));
    expect(await s.send(again)).toBe("done");
    await wentThrough(s, asked.proposalId);
  });

  test("a job is begun, an error stands beside it, and the first look finds nothing: done", async () => {
    const { s, asked } = await waiting();
    s.it.on.Cancel = ["both"];
    s.it.late = 1;
    expect(await s.send(asked)).toBe("done");
    await wentThrough(s, asked.proposalId);
  });

  test("the same, and it never shows: in doubt, never refused", async () => {
    const { s, asked } = await waiting();
    s.it.on.Cancel = ["both"];
    s.it.late = 99;
    await s.later(asked);
    await s.age(asked, 31);
    await s.later(asked);
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect((await s.row(asked.proposalId)).sentAt).not.toBeNull();
  });

  const job = { id: "gid://shopify/Job/1" };
  const error = (code: string | null, message = "No.") => ({ code, message });
  const answered = (
    of: object | null,
    code?: string,
  ): Record<string, unknown> => ({
    data: { orderCancel: of },
    ...(code && { errors: [{ message: "No.", extensions: { code } }] }),
  });
  const no = { job: null, orderCancelUserErrors: [error("INVALID")] };
  const yes = { job, orderCancelUserErrors: [] };
  const with_ = (...orderCancelUserErrors: object[]) =>
    answered({ job: null, orderCancelUserErrors });
  // One after another, for as often as it is asked. The order is never seen
  // cancelled, though after each of these it may be, a moment later.
  test.each<[string, unknown[], "later" | "in_doubt" | "refused"]>([
    ["a job", [answered(yes)], "later"],
    ["a job and an error", [answered({ ...no, job })], "later"],
    ["a job without an id", [answered({ ...no, job: {} })], "later"],
    ["no job and no error", [with_()], "later"],
    ["an error without words", [with_(error("INVALID", " "))], "later"],
    ["an error inside Shopify", [with_(error("INTERNAL_ERROR"))], "later"],
    [
      "a no beside an error inside Shopify",
      [with_(error("INVALID"), error("INTERNAL_ERROR"))],
      "later",
    ],
    ["an error without a code", [with_(error(null))], "later"],
    ["an error of a new kind", [with_(error("SOMETHING_NEW"))], "later"],
    ["errors beside a job", [answered(yes, "INTERNAL_SERVER_ERROR")], "later"],
    ["errors beside a no", [answered(no, "INTERNAL_SERVER_ERROR")], "later"],
    [
      "a wait beside a job, and a no after it",
      [answered(yes, "THROTTLED"), answered(no)],
      "later",
    ],
    [
      "a missing right beside a job",
      [answered(yes, "ACCESS_DENIED")],
      "in_doubt",
    ],
    ["nothing of the cancellation", [answered(null)], "later"],
    ["no data", [{ data: null }], "later"],
    [
      "a no without its job",
      [answered({ orderCancelUserErrors: [error("INVALID")] })],
      "later",
    ],
    ["a job without its errors", [answered({ job })], "later"],
    ["no JSON", ["<html>"], "later"],
    ["a no in words", [answered(no)], "refused"],
    ["an order it does not know", [with_(error("NOT_FOUND"))], "refused"],
    [
      "a missing right to refund",
      [with_(error("NO_REFUND_PERMISSION"))],
      "refused",
    ],
  ])("Shopify answers the first request with %s", async (_, said, ends) => {
    const { s, asked } = await waiting();
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (...given: Parameters<typeof fetch>) => {
      if (!`${given[1]?.body}`.includes("orderCancel(")) return real(...given);
      const next = said.length > 1 ? said.shift() : said[0];
      return new Response(
        typeof next === "string" ? next : JSON.stringify(next),
      );
    });
    try {
      if (ends === "later") await s.later(asked);
      else if (ends === "in_doubt")
        expect(await s.send(asked)).toBe("in_doubt");
      else
        expect(await s.send(asked)).toEqual({ refused: "Shopify said: No." });
    } finally {
      vi.unstubAllGlobals();
    }
    const row = await s.row(asked.proposalId);
    expect(row.state).toBe(ends === "later" ? "pending" : ends);
    expect(row.sentAt === null).toBe(ends === "refused");
  });

  describe("and its money", () => {
    const arrives = (order: Order) => {
      order.refunds[0].transactions.nodes[0].status = "SUCCESS";
      order.totalRefundedSet = amount("148.86");
      order.displayFinancialStatus = "REFUNDED";
    };

    test("comes later: not done before that, and nothing is sent again", async () => {
      const { s, asked } = await waiting();
      s.it.payments = "PENDING";
      await s.later(asked);
      await s.age(asked, 31);
      await s.later(asked);
      expect(await s.look()).toMatchObject({ state: "working", actions: [] });
      arrives(s.order);
      expect(await s.send(asked)).toBe("done");
      expect(s.it.cancels).toHaveLength(1);
      await wentThrough(s, asked.proposalId);
    });

    test("arrives while we look: done", async () => {
      const { s, asked } = await waiting();
      s.it.payments = "PENDING";
      const sending = s.send(asked);
      await until(() => expect(s.order.refunds).toHaveLength(1));
      arrives(s.order);
      expect(await sending).toBe("done");
    });

    test.each([
      "PENDING",
      "FAILURE",
      "none",
    ])("never comes (%s): in doubt on the last try, and never done", async (payments) => {
      const { s, asked } = await waiting();
      s.it.payments = payments;
      if (payments === "none") {
        // Cancelled as ours, and no refund was made with it.
        s.it.held = ["Job"];
        await s.later(asked);
        const { id } = await s.row(asked.proposalId);
        cancelAtShopify(s.order, noteOf(id), []);
        s.it.held = [];
      } else await s.later(asked);
      await s.age(asked, 25 * 3_600);
      await s.later(asked);
      expect(await s.send(asked, true)).toBe("in_doubt");
      expect(await s.look()).toMatchObject({
        state: "in_doubt",
        reply: null,
        actions: [],
      });
      expect(s.it.cancels).toHaveLength(1);
    });

    test("was refunded in part before: the rest goes back, and both count once", async () => {
      const order = packing();
      byStaff(order, "23.33");
      const s = await store(order);
      const asked = await s.approved({ ...cancelIt, amountCents: 12553 });
      expect(await s.send(asked)).toBe("done");
      await wentThrough(s, asked.proposalId, 12553);
      // The part before was given on another day.
      expect(await pastVolume(s, 99, 12554)).toBeNull();
      expect(await pastVolume(s, 99, 12553)).toMatchObject({
        why: expect.stringContaining("$125.53 has already gone out today"),
      });
    });
  });

  describe("and staff who cancel it themselves", () => {
    const NOT_MINE = "Order 1007 was cancelled, but not by me.";

    test("while the question waits: the old approval does not count", async () => {
      const s = await store(packing());
      const asked = await s.ask(cancelIt);
      cancelAtShopify(s.order, null);
      const said = await s.answer(asked.id, {
        choice: "approve",
        proposalHash: asked.hash,
      });
      expect(said).toMatchObject({
        why: "facts_changed",
        changes: expect.arrayContaining([
          "The order went from processing to cancelled.",
        ]),
      });
      await nothingSent(s, asked.proposalId);
    });

    test("between the yes and the request: nothing is sent, and a person is told", async () => {
      const { s, asked } = await waiting();
      cancelAtShopify(s.order, null);
      expect(await s.send(asked)).toEqual({
        refused: "The order was cancelled in Shopify before this went out.",
      });
      await nothingSent(s, asked.proposalId);
      expect(await s.look()).toMatchObject({
        state: "working",
        executions: ["refused"],
      });
    });

    test.each<[string, string | null]>([
      ["without a note", null],
      ["with a note of their own", "Customer called"],
    ])("while ours is on its way, %s: in doubt, and nobody says that Shepley did it", async (_, note) => {
      const { s, asked } = await waiting();
      s.it.held = ["Job"];
      await s.later(asked);
      cancelAtShopify(s.order, note);
      s.it.held = [];
      expect(await s.send(asked)).toEqual({ in_doubt: NOT_MINE });
      expect(await s.send(asked)).toBe("in_doubt");
      expect(await s.look()).toMatchObject({
        state: "in_doubt",
        reply: null,
        executions: ["in_doubt"],
      });
      // Their refund stands on the order, and nothing of ours.
      await s.copy();
      expect(await rowsOfActions(s)).toEqual([
        { kind: "refund", cents: 14886, ...free },
      ]);
    });

    test("right before our first request, whose no says so: in doubt with the same words", async () => {
      const { s, asked } = await waiting();
      s.it.held = ["Cancel"];
      const sending = s.send(asked);
      await until(() => expect(s.it.calls).toContain("Cancel"));
      cancelAtShopify(s.order, null);
      s.it.held = [];
      expect(await sending).toEqual({ in_doubt: NOT_MINE });
      expect(s.order.refunds).toHaveLength(1);
    });

    test("cancelled, and Shopify has yet to show by whom: nobody says that it was not us", async () => {
      const { s, asked } = await waiting();
      s.it.held = ["Job"];
      await s.later(asked);
      cancelAtShopify(s.order, null);
      Object.assign(s.order, { cancellation: null });
      await s.later(asked);
      expect(await s.send(asked, true)).toBe("in_doubt");
      s.it.held = [];
    });
  });

  test("two cases cancel one order: one is done, and the other in doubt without saying that it was not Shepley", async () => {
    const { s, asked } = await waiting();
    const other = await s.ticket();
    await copyFor(s.workspaceId, other);
    const second = await s.yes(await s.ask(cancelIt, other));
    s.it.held = ["Job"];
    await s.later(asked);
    await s.later(second);
    s.it.held = [];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    // Whichever job Shopify began first.
    const ends = [await s.send(asked), await s.send(second)];
    expect(ends.toSorted()).toEqual(["done", "in_doubt"]);
    expect(s.order.refunds).toHaveLength(1);
    expect(await rowsOfActions(s)).toHaveLength(2);
  });

  test("the parcel went out while the question waited, or right after the yes: nothing is sent", async () => {
    const s = await store(packing());
    const asked = await s.ask(cancelIt);
    sendParcel(s.order);
    expect(
      await s.answer(asked.id, { choice: "approve", proposalHash: asked.hash }),
    ).toMatchObject({
      why: "facts_changed",
      changes: ["The order went from processing to in_transit."],
    });
    await nothingSent(s, asked.proposalId);

    // The copy right before the request has not seen it.
    const t = await waiting();
    sendParcel(t.s.order);
    expect(await t.s.send(t.asked)).toEqual({
      refused: "A parcel of this order had gone out before this did.",
    });
    await nothingSent(t.s, t.asked.proposalId);
  });

  test.each<[string, (order: Order) => void]>([
    ["staff refund a part", (order) => byStaff(order, "23.33")],
    ["the parcel goes out", sendParcel],
    ["staff cancel it", (order) => cancelAtShopify(order, null)],
  ])("%s, and the copy has it: changed, before Shopify is asked", async (_, change) => {
    const { s, asked } = await waiting();
    change(s.order);
    await s.copy();
    s.it.calls = [];
    expect(await s.send(asked)).toBe("changed");
    expect(s.it.calls).toEqual([]);
    await nothingSent(s, asked.proposalId);
    expect((await s.row(asked.proposalId)).state).toBe("undone");
  });

  test("the copy changes while Shopify is asked: changed, and nothing is sent", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Cancellation"];
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toEqual(["Cancellation"]));
    // Which the look itself does not see.
    s.order.returnStatus = "IN_PROGRESS";
    await s.copy();
    s.it.held = [];
    expect(await sending).toBe("changed");
    await nothingSent(s, asked.proposalId);
  });

  test("staff open a return for it, which only the copy sees: it is not sent, nor sent again", async () => {
    const { s, asked } = await waiting();
    s.order.returnStatus = "IN_PROGRESS";
    await s.copy();
    expect(await s.send(asked)).toBe("changed");
    await nothingSent(s, asked.proposalId);

    const t = await unheard();
    t.s.order.returnStatus = "IN_PROGRESS";
    expect(await t.s.send(t.asked)).toBe("in_doubt");
    expect(t.s.it.calls).not.toContain("Cancel");
  });

  test("the parcel went out after a request that nobody heard of: not sent again, and in doubt", async () => {
    const { s, asked } = await unheard();
    sendParcel(s.order);
    await s.later(asked);
    expect(await s.send(asked, true)).toBe("in_doubt");
    expect(s.it.calls).not.toContain("Cancel");
    expect((await s.row(asked.proposalId)).sentAt).not.toBeNull();
  });

  test.each<[string, string, (s: Store) => void]>([
    [
      "staff refunded a part",
      "Shopify did not show that exactly the approved amount was left to refund.",
      (s) => byStaff(s.order, "23.33"),
    ],
    [
      "a second payment came",
      "Shopify did not show that exactly the approved amount was left to refund.",
      (s) => s.order.transactions.push({ ...s.order.transactions[2] }),
    ],
    [
      "more payments came than an answer holds",
      "Shopify did not show that exactly the approved amount was left to refund.",
      (s) => {
        const failed = { ...s.order.transactions[2], status: "FAILURE" };
        while (s.order.transactions.length < 20)
          s.order.transactions.push(failed);
      },
    ],
    [
      "the payment did not go through",
      "Shopify did not show that exactly the approved amount was left to refund.",
      (s) => {
        s.order.transactions[2].status = "FAILURE";
      },
    ],
    [
      "the order is gone",
      "Shopify no longer showed this order.",
      (s) => {
        s.it.orders = [];
      },
    ],
  ])("since the last copy %s: nothing is sent", async (_, why, change) => {
    const { s, asked } = await waiting();
    change(s);
    expect(await s.send(asked)).toEqual({ refused: why });
    await nothingSent(s, asked.proposalId);
  });

  test("Shopify does not answer before the request: tried again, and nothing was sent", async () => {
    const { s, asked } = await waiting();
    s.it.on.Cancellation = [503];
    await s.later(asked);
    await nothingSent(s, asked.proposalId);
    expect(await s.send(asked)).toBe("done");
  });

  test("nobody approved it: refused, and Shopify is not asked", async () => {
    const { s, asked } = await waiting();
    expect(await s.send({ ...asked, id: null })).toBe("refused");
    expect(s.it.calls).toEqual([]);
  });

  test("the app is removed before the request: a person is told so. After it: in doubt", async () => {
    const { s, asked } = await waiting();
    s.it.follower = null;
    await shopify.remove(s.address);
    expect(await s.send(asked)).toEqual({
      refused: "Shopify no longer lets Shepley in.",
    });
    await nothingSent(s, asked.proposalId);

    const t = await waiting();
    t.s.it.on = { Cancel: ["lost"], Cancellation: ["yes", 503] };
    await t.s.later(t.asked);
    t.s.it.follower = null;
    await shopify.remove(t.s.address);
    expect(await t.s.send(t.asked)).toBe("in_doubt");
  });

  test("it went through, and the copy after it fails: closed, and the next copy adds the refund alone", async () => {
    const { s, asked } = await waiting();
    s.it.on.Sender = [503];
    expect(await s.send(asked)).toBe("done");
    expect(await rowsOfActions(s)).toMatchObject([{ kind: "cancel_order" }]);
    // Nobody may ever copy it again, so ours counts until the refund is there.
    await counts(s, 1, 14886);
    expect(await readByCrew(s)).toEqual([["cancel_order", 14886]]);
    await s.copy();
    await wentThrough(s, asked.proposalId);
    expect(await rowsOfActions(s)).toHaveLength(2);
    await counts(s, 1, 14886);
    expect(await readByCrew(s)).toEqual([["refund", 14886]]);
  });

  describe("counts, whatever the copy has of the refund that Shopify made", () => {
    /** Ours is under way, and Shopify's job has not begun. */
    async function begun(s: Store, p: Proposal = cancelIt) {
      const asked = await s.approved(p);
      s.it.held = ["Job"];
      await s.later(asked);
      const { id } = await s.row(asked.proposalId);
      /** The job, with a payment that failed before one that went through. */
      const twoTries = () => {
        cancelAtShopify(s.order, noteOf(id), ["FAILURE", "SUCCESS"]);
        s.it.held = [];
      };
      return { asked, twoTries };
    }

    test("a payment of it failed and another went through, so no copy ever has it: once", async () => {
      const s = await store(packing());
      const { asked, twoTries } = await begun(s);
      twoTries();
      expect(await s.send(asked)).toBe("done");
      expect(await rowsOfActions(s)).toMatchObject([{ kind: "cancel_order" }]);
      await counts(s, 1, 14886);
    });

    test("the same, and staff gave a part back in between: too much, and not too little", async () => {
      const s = await store(packing());
      const { asked, twoTries } = await begun(s);
      giveBack(s.order, 2333, ["SUCCESS"], []);
      twoTries();
      expect(await s.send(asked)).toBe("done");
      // How much of ours their part was, no row says.
      await counts(s, 2, 14886 + 2333);
    });

    test("staff had given back more than what was left, a moment before: both count, before and after the copy", async () => {
      const order = packing();
      giveBack(order, 10000, ["SUCCESS"], []);
      const s = await store(order);
      const asked = await s.approved({ ...cancelIt, amountCents: 4886 });
      s.it.on.Sender = [503];
      expect(await s.send(asked)).toBe("done");
      expect(await rowsOfActions(s)).toHaveLength(2);
      await counts(s, 2, 14886);
      await s.copy();
      expect(await rowsOfActions(s)).toHaveLength(3);
      await counts(s, 2, 14886);
    });

    test("another case had refunded a part of it: both count once", async () => {
      const s = await store(packing());
      expect(await s.send(await s.approved())).toBe("done");
      const other = await s.ticket();
      await copyFor(s.workspaceId, other);
      const rest = { ...cancelIt, amountCents: 12553 };
      expect(await s.send(await s.yes(await s.ask(rest, other)))).toBe("done");
      expect(await rowsOfActions(s)).toHaveLength(3);
      await counts(s, 2, 14886);
    });

    test("another order of theirs was refunded in full: it does not stand for this one", async () => {
      const s = await store(packing());
      const second = packing(1008);
      giveBack(second, 14886, ["SUCCESS"], []);
      s.it.orders.push(second);
      await s.copy();
      const asked = await s.approved(cancelIt);
      s.it.on.Sender = [503];
      expect(await s.send(asked)).toBe("done");
      await counts(s, 2, 2 * 14886);
    });
  });

  test("its case has an action already, which should never be: closed all the same", async () => {
    const { s, asked } = await waiting();
    await s.in((tx) =>
      tx.insert(shopActions).values({
        workspaceId: s.workspaceId,
        id: "act_before",
        caseId: s.caseId,
        orderId: "100700",
        kind: "replacement",
        lines: [],
      }),
    );
    expect(await s.send(asked)).toBe("done");
    expect(await s.look()).toMatchObject({ state: "closed" });
  });

  test("a refund that carries our note, as Shopify could put it there, is not taken for ours", async () => {
    const { s, asked } = await waiting();
    s.it.held = ["Job"];
    await s.later(asked);
    const { id } = await s.row(asked.proposalId);
    cancelAtShopify(s.order, noteOf(id));
    s.order.refunds[0].note = noteOf(id);
    s.it.held = [];
    await s.copy();
    expect(await rowsOfActions(s)).toEqual([
      { kind: "refund", cents: 14886, ...free },
    ]);
    expect(await s.send(asked)).toBe("done");
    await wentThrough(s, asked.proposalId);
    expect(await rowsOfActions(s)).toHaveLength(2);
  });

  test("whoever counts what was done counts it once", async () => {
    const { s, asked } = await waiting();
    expect(await s.send(asked)).toBe("done");
    await counts(s, 1, 14886);

    // What the crew reads of the order on another ticket of this customer.
    const other = await s.ticket();
    await copyFor(s.workspaceId, other);
    const read = await s.in((tx) =>
      runTool(tx, other, "get_order", { orderNumber: 1007 }, new Date()),
    );
    expect(JSON.parse(read.content).earlierActions).toEqual([
      { kind: "refund", amountCents: 14886, daysAgo: 0 },
    ]);
    // By its case it is the cancellation, with what it gave back.
    const what = { orderNumber: 1007, amountCents: 14886 };
    const { action } = await s.in((tx) => readCase(tx, s.caseId));
    expect(action).toMatchObject({ kind: "cancel_order", ...what });
  });

  test("the words of its case go: the cancellation and its refund stay with their order", async () => {
    const { s, asked } = await waiting();
    expect(await s.send(asked)).toBe("done");
    for (const table of [
      "cases",
      "case_events",
      "asks",
      "decisions",
      "executions",
    ])
      await owner.query(
        `update ${table} set created_at = now() - interval '91 days'
         ${table === "executions" ? ", updated_at = now() - interval '91 days'" : ""}
         where workspace_id = $1`,
        [s.workspaceId],
      );
    const { rows } = await s.in((tx) =>
      tx.execute(sql`select blank_case(${s.caseId}) as done`),
    );
    expect(rows).toEqual([{ done: true }]);
    expect(await rowsOfActions(s)).toHaveLength(2);
  });
});

describe("while Shepley is stopped", () => {
  test.each(
    stops,
  )("%s, a cancellation that was never sent waits", async (_, word, stop) => {
    const s = await store(packing());
    const asked = await s.approved(cancelIt);
    await stop(s, true);
    expect(await s.send(asked)).toBe(word);
    expect(s.it.calls).toEqual([]);
    await stop(s, false);
    s.it.held = ["Cancellation"];
    const sending = s.send(asked);
    await until(() => expect(s.it.calls).toEqual(["Cancellation"]));
    await stop(s, true);
    s.it.held = [];
    expect(await sending).toBe(word);
    expect(s.it.cancels).toEqual([]);
    expect((await s.row(asked.proposalId)).sentAt).toBeNull();
    await stop(s, false);
    expect(await s.send(asked)).toBe("done");
  });

  test.each(
    stops,
  )("%s, a cancellation that was sent is looked up all the same, and never sent again", async (_, word, stop) => {
    const s = await store(packing());
    const asked = await s.approved(cancelIt);
    s.it.held = ["Job"];
    await s.later(asked);
    await s.age(asked, 31);
    await stop(s, true);
    // Its job has not begun, so a look finds nothing. That is no "stopped",
    // which tells a person that nothing went out.
    s.it.calls = [];
    if (word === "paused") expect(await s.send(asked)).toBe("paused");
    else await s.later(asked);
    expect(s.it.calls).toEqual(["Cancellation"]);
    expect(s.it.cancels).toHaveLength(1);
    s.it.held = [];
    await until(() => expect(s.order.cancelledAt).not.toBeNull());
    expect(await s.send(asked)).toBe("done");
    expect(s.it.cancels).toHaveLength(1);
    expect(await s.look()).toMatchObject({
      state: "closed",
      executions: ["done"],
    });
  });

  test.each(
    stops,
  )("%s, a cancellation that nobody heard of is not sent again", async (_, word, stop) => {
    const s = await store(packing());
    const asked = await s.approved(cancelIt);
    s.it.on.Cancel = ["unheard"];
    await s.later(asked);
    await s.age(asked, 31);
    // It comes while the order is copied for the second request.
    s.it.held = ["Sender"];
    s.it.calls = [];
    const sending = s.send(asked).catch(() => "later");
    await until(() => expect(s.it.calls).toContain("Sender"));
    await stop(s, true);
    s.it.held = [];
    expect(await sending).toBe(word === "paused" ? "paused" : "later");
    expect(await s.send(asked, true)).toBe(
      word === "paused" ? "paused" : "in_doubt",
    );
    expect(s.it.cancels).toEqual([]);
    expect(s.order.cancelledAt).toBeNull();
  });
});

describe("the pieces", () => {
  const id = "exe_0a1b2c3d-0000-4000-8000-0123456789ab";

  /** Cancelled as ours, with these payments and what went back of them. */
  const over = (
    paid: string[],
    back: [string, string][],
    more: object = {},
  ) => ({
    cancelledAt: "2026-12-12T09:00:00Z",
    cancellation: { staffNote: noteOf(id) },
    totalRefundedSet: amount(
      amountOf(
        back
          .filter(([, status]) => status === "SUCCESS")
          .reduce((sum, [text]) => sum + centsOf(text), 0),
      ),
    ),
    transactions: paid.map((text) => ({
      kind: "SALE",
      status: "SUCCESS",
      amountSet: amount(text),
    })),
    fulfillments: [],
    refunds: back.map(([text, status]) => refundAtShopify(900, text, [status])),
    ...more,
  });
  const ofOrder = (order: unknown, amountCents = 14886) =>
    look(showing(order), "100700", id, {
      action: "cancel_order",
      lines: [],
      amountCents,
    });
  const all: [string, string][] = [["148.86", "SUCCESS"]];
  test.each<[string, string, unknown, number?]>([
    [
      "is not cancelled",
      "nothing",
      over(["148.86"], [], { cancelledAt: null, cancellation: null }),
    ],
    ["had one payment, and all went back", "done", over(["148.86"], all)],
    [
      "had a part refunded before, and then the rest",
      "done",
      over(
        ["148.86"],
        [
          ["23.33", "SUCCESS"],
          ["125.53", "SUCCESS"],
        ],
      ),
      12553,
    ],
    [
      "had a part refunded before, and not the rest",
      "under_way",
      over(["148.86"], [["23.33", "SUCCESS"]]),
      12553,
    ],
    [
      "had two payments, and both went back",
      "done",
      over(
        ["100.10", "48.76"],
        [
          ["100.10", "SUCCESS"],
          ["48.76", "SUCCESS"],
        ],
      ),
    ],
    [
      "had two payments, and one went back",
      "under_way",
      over(["100.10", "48.76"], [["100.10", "SUCCESS"]]),
    ],
    [
      "had three that no fraction adds up to",
      "done",
      over(
        ["0.10", "0.20", "0.70"],
        [
          ["0.30", "SUCCESS"],
          ["0.70", "SUCCESS"],
        ],
      ),
      100,
    ],
    ["was never paid, though money was to go back", "under_way", over([], [])],
    [
      "had only a payment that failed",
      "under_way",
      over([], [], {
        transactions: [
          { kind: "SALE", status: "FAILURE", amountSet: amount("148.86") },
        ],
      }),
    ],
    [
      "gave back a cent less",
      "under_way",
      over(["148.86"], [["148.85", "SUCCESS"]]),
    ],
    [
      "has its refund pending",
      "under_way",
      over(["148.86"], [["148.86", "PENDING"]]),
    ],
    [
      "has it pending, and counted already",
      "under_way",
      over(["148.86"], [["148.86", "PENDING"]], {
        totalRefundedSet: amount("148.86"),
      }),
    ],
    [
      "has a total that says less than its refunds",
      "under_way",
      over(["148.86"], all, { totalRefundedSet: amount("23.33") }),
    ],
    [
      "has more payments than an answer holds",
      "under_way",
      over(Array(20).fill("1.0"), [["20.0", "SUCCESS"]]),
      2000,
    ],
    [
      "has no note",
      "not_ours",
      over(["148.86"], all, { cancellation: { staffNote: null } }),
    ],
    [
      "has our note among other words",
      "not_ours",
      over(["148.86"], all, {
        cancellation: { staffNote: `${noteOf(id)} too` },
      }),
    ],
    [
      "does not say yet who cancelled it",
      "under_way",
      over(["148.86"], all, { cancellation: null }),
    ],
    ["is shown no more", "other", null],
    [
      "was cancelled for another case",
      "other",
      over(["148.86"], all, {
        cancellation: { staffNote: noteOf(`exe_${crypto.randomUUID()}`) },
      }),
    ],
  ])("an order to cancel that %s: %s", async (_, state, order, amountCents) => {
    expect(await ofOrder(order, amountCents)).toBe(state);
  });

  test("a note is never longer than Shopify takes for a cancellation", () => {
    expect(noteOf(id).length).toBeLessThanOrEqual(255);
  });
});
