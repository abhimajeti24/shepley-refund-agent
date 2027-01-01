import { asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  asks,
  caseEvents,
  decisions,
  executions,
  proposals,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { actionNouns, money, plural } from "@/lib/format";
import { countedOnce, type Proposal } from "./actions";
import { doneByHand } from "./by-hand";
import { copyIsNewer, type Sent, sentElsewhere } from "./sent";
import type { Currency } from "./store";

// What may have gone out on an order already, whoever sent it. Somebody is about to
// pay by hand, so this rests on all that Shepley wrote down and on the last copy
// from Shopify together. Nothing is left out because one of the two does not have it.

type Gave = "cancel_order" | "refund" | "store_credit" | "replacement";
/** One thing that may have gone out, and how sure that is. */
type Out = { order: number } & (
  | {
      /** Shopify showed or confirmed it, or staff closed their case with it. */
      how: "known" | "a person said so";
      action: Gave;
      /** In cents, and how many of a replacement. */
      much: number;
      /** Whether nobody can tell it from the money that Shopify shows. */
      maybeSame?: boolean;
    }
  | {
      /** Staff's word, which Shepley has not written down as done. */
      how: "staff said so" | "staff said so, and stopped it";
      action: Proposal["action"];
      cents: number | null;
      own: boolean;
    }
  /** Cancelled in a copy, which does not show all of its money back. */
  | { how: "not all back"; hidden: boolean }
  /** Money on its way in the last copy, whoever sent it. */
  | { how: "on its way" }
  /** Sent for another case, and nobody knows, or a person said that it didn't. */
  | { how: "can turn up"; says: string }
);
type Asking = {
  caseId: string;
  /** What was sent for the case itself. It is told apart, so it is not in here. */
  sent: Sent | null;
  /** The order of its draft, or those of its customer where it has none. */
  orders: number[];
  /**
   * Without one only what a case of Shepley did counts. All else there is to be
   * seen in Shopify, and would stand on each case of the customer.
   */
  drafted: boolean;
};

const sumOf = (rows: { cents: number | null }[]) =>
  rows.reduce((sum, r) => sum + (r.cents ?? 0), 0);

async function outOn(
  tx: Tx,
  { caseId, sent, orders, drafted }: Asking,
): Promise<Out[]> {
  const rows = await tx
    .select({
      order: shopOrders,
      kind: shopActions.kind,
      cents: shopActions.amountCents,
      caseId: shopActions.caseId,
      counted: sql<boolean | null>`${countedOnce}`,
      /** Null too for what no execution did, which only a copy writes down. */
      copyIsNewer,
      executionId: shopActions.executionId,
      /**
       * Written down on a person's word alone. Shopify's own rows have its ids, and
       * a cancellation can have been shown as done when they said it.
       */
      said: sql<boolean>`(starts_with(${shopActions.id}, 'act_') and exists (select 1 from ${decisions} join ${asks} on ${asks.id} = ${decisions.askId} where ${asks.caseId} = ${shopActions.caseId} and ${decisions.choice} = 'went_out' and not exists (select 1 from ${caseEvents} where ${caseEvents.caseId} = ${asks.caseId} and ${caseEvents.kind} = 'decision' and ${caseEvents.data}->>'askId' = ${asks.id} and ${caseEvents.data}->>'shown' = 'done')))`,
      byCase: sql<boolean>`exists (select 1 from ${executions} join ${proposals} on ${proposals.id} = ${executions.proposalId} where ${proposals.orderNumber} = ${shopOrders.number} and ${proposals.caseId} <> ${caseId} and (${executions.sentAt} is not null or ${executions.state} = 'done'))`,
    })
    .from(shopOrders)
    .leftJoin(shopActions, eq(shopActions.orderId, shopOrders.id))
    .leftJoin(executions, eq(executions.id, shopActions.executionId))
    .where(inArray(shopOrders.number, orders))
    .orderBy(asc(shopOrders.number));
  const found: Out[] = [];
  for (const number of new Set(rows.map((r) => r.order.number))) {
    const all = rows.filter((r) => r.order.number === number);
    const [{ order, byCase }] = all;
    if (!drafted && !byCase) continue;
    const mine = sent?.p.orderNumber === number ? sent : null;
    const cancelled = order.status === "cancelled";
    // What Shopify confirmed counts until a newer copy. Of a cancellation that is
    // all of its money.
    const confirmed = all.filter(
      (r) =>
        (r.kind === "refund" || r.kind === "cancel_order") &&
        r.executionId &&
        !r.said &&
        !r.copyIsNewer,
    );
    const notAll =
      !!order.misfit?.includes("cancelled_unrefunded") &&
      !confirmed.some(
        (r) => r.kind === "cancel_order" && r.copyIsNewer === false,
      );
    // Its own line says that the order is cancelled.
    const byMe = cancelled && mine?.p.action === "cancel_order";
    // Where all of its money is back, nobody has to hear more of it.
    const allByMe = byMe && !notAll;
    const others = all.filter((r) => r.caseId !== caseId);
    // A copy that shows the order as cancelled has what came back too. So a person's
    // word on a cancellation counts only until then.
    const cancels = others.filter(
      (r) => r.kind === "cancel_order" && (!cancelled || confirmed.includes(r)),
    );
    const refunds = others.filter(
      (r) =>
        r.counted &&
        (r.kind === "refund" || cancels.includes(r)) &&
        !(allByMe && !r.caseId),
    );
    // The refunds that Shopify has shown, so the copied total holds them too.
    const shown = all.filter((r) => r.kind === "refund" && !r.said);
    const own = shown.filter((r) => r.caseId === caseId);
    // While the copy can lack something, the same money stands in its total and in
    // the rows, so the larger of the two counts. More than all of the order is some
    // of it twice.
    const known = Math.max(
      allByMe ? 0 : order.refundedCents - sumOf(own),
      confirmed.length
        ? Math.min(order.totalCents, sumOf(refunds.filter((r) => !r.said)))
        : 0,
    );
    // A word keeps the amount that was said, and adds nothing once all of the order
    // came back. Money that no row explains can be the same, and so can what would
    // be more than the order cost.
    const back = known + sumOf(own);
    const word =
      back < order.totalCents ? sumOf(refunds.filter((r) => r.said)) : 0;
    const maybeSame =
      order.refundedCents > sumOf(shown) || back + word > order.totalCents;
    const add = (
      action: Gave,
      much: number,
      how: "known" | "a person said so" = "known",
      maybeSame = false,
    ) =>
      much > 0 && found.push({ order: number, how, action, much, maybeSame });
    if (!byMe && (cancelled || cancels.length))
      add(
        "cancel_order",
        1,
        !cancelled && cancels.every((r) => r.said)
          ? "a person said so"
          : "known",
      );
    add("refund", known);
    add("refund", word, "a person said so", maybeSame);
    add("store_credit", sumOf(others.filter((r) => r.kind === "store_credit")));
    add("replacement", others.filter((r) => r.kind === "replacement").length);
    if (notAll)
      found.push({ order: number, how: "not all back", hidden: order.hidden });
    // Also where its own line says the same: `toKnow` tells each sentence once.
    if (order.misfit?.includes("refund_open"))
      found.push({ order: number, how: "on its way" });
  }
  const words = await tx
    .select({
      id: proposals.id,
      caseId: proposals.caseId,
      order: proposals.orderNumber,
      action: proposals.action,
      cents: proposals.amountCents,
      stopped: sql<boolean>`exists (select 1 from ${caseEvents} where ${caseEvents.caseId} = ${asks.caseId} and ${caseEvents.kind} = 'undo' and ${caseEvents.data}->>'askId' = ${asks.id})`,
      written: sql<boolean>`exists (select 1 from ${executions} where ${executions.proposalId} = ${proposals.id} and ${executions.state} = 'done')`,
    })
    .from(decisions)
    .innerJoin(asks, eq(asks.id, decisions.askId))
    .innerJoin(proposals, eq(proposals.id, decisions.proposalId))
    .where(
      or(eq(proposals.caseId, caseId), inArray(proposals.orderNumber, orders)),
    )
    .orderBy(asc(asks.createdAt));
  for (const w of words) {
    const own = w.caseId === caseId;
    // What another case closed with is in the rows above. A label gives nobody
    // anything, so only its own case has to know.
    if (!doneByHand(w.action) || w.order === null) continue;
    if (!own && (w.written || w.action === "return_label")) continue;
    // One that was said twice is told once, as done if that stands.
    const same = words.filter((other) => other.id === w.id);
    if (same[0] !== w) continue;
    found.push({
      order: w.order,
      how: same.every((other) => other.stopped)
        ? "staff said so, and stopped it"
        : "staff said so",
      action: w.action,
      cents: w.cents,
      own,
    });
  }
  for (const { number, open, says } of await sentElsewhere(tx, caseId, orders))
    found.push({
      order: number,
      how: "can turn up",
      says: open
        ? `${says} Look at order ${number} in Shopify before you refund anything.`
        : says,
    });
  return found;
}

/** That money may be on its way there: a copy writes down only what arrived. */
export const onItsWay = (order: number | null) =>
  `The last copy from Shopify shows a refund on order ${order} that gave no money back, or not yet.`;

/** The same in sentences, by action, amount and order. Connected apps read them too. */
export async function outInWords(
  tx: Tx,
  asking: Asking,
  currency: Currency,
): Promise<string[]> {
  const found = await outOn(tx, asking);
  const had = new Map<number, string[]>();
  const first: string[] = [];
  const rest: string[] = [];
  for (const o of found) {
    if (o.how === "can turn up")
      // A case without a draft is about no order yet.
      rest.push(
        asking.drafted
          ? o.says
          : o.says.replaceAll("this order", `order ${o.order}`),
      );
    else if (o.how === "not all back")
      rest.push(
        `${o.hidden ? "An earlier copy from Shopify showed" : "The last copy from Shopify shows"} order ${o.order} as cancelled, and not all of the money went back. Look there before you refund anything or say no.`,
      );
    else if (o.how === "on its way")
      rest.push(
        `${onItsWay(o.order)} Look at it there before you refund anything.`,
      );
    else if ("own" in o) {
      const what = `${actionNouns[o.action]}${o.cents === null ? "" : ` of ${money(o.cents, currency)}`} for order ${o.order}`;
      const since =
        o.how === "staff said so, and stopped it"
          ? ", and then stopped it here."
          : o.own
            ? ". Shepley did not close the case with it, so no reply was released."
            : ". Shepley has not closed that case with it.";
      (o.own ? first : rest).push(
        `Staff said${o.own ? "" : " for another case"} that the ${what} is done in Shopify${since} Look there before you do it again.`,
      );
    } else {
      const what =
        {
          cancel_order: "cancelled",
          refund: `${money(o.much, currency)} refunded`,
          store_credit: `${money(o.much, currency)} given in store credit`,
          replacement: `${plural(o.much, "replacement")} sent`,
        }[o.action] +
        (o.how === "a person said so" ? " as a person said" : "") +
        (o.maybeSame ? ", perhaps partly the same money" : "");
      had.set(o.order, [...(had.get(o.order) ?? []), what]);
    }
  }
  return [
    ...first,
    ...[...had].map(
      ([order, what]) =>
        `Already on order ${order}: ${what.join(", ")}. Look whether that covers this before you give more.`,
    ),
    ...rest,
  ];
}
