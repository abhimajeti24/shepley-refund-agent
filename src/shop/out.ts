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
import { type Sent, sentElsewhere } from "./sent";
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
    }
  | {
      /** Staff's word, which Shepley has not written down as done. */
      how: "staff said so" | "staff said so, and stopped it";
      action: Proposal["action"];
      cents: number | null;
      own: boolean;
    }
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
      /** Written down on a person's word. Shopify's own rows have its ids. */
      said: sql<boolean>`(starts_with(${shopActions.id}, 'act_') and exists (select 1 from ${decisions} join ${asks} on ${asks.id} = ${decisions.askId} where ${asks.caseId} = ${shopActions.caseId} and ${decisions.choice} = 'went_out'))`,
      byCase: sql<boolean>`exists (select 1 from ${executions} join ${proposals} on ${proposals.id} = ${executions.proposalId} where ${proposals.orderNumber} = ${shopOrders.number} and ${proposals.caseId} <> ${caseId} and (${executions.sentAt} is not null or ${executions.state} = 'done'))`,
    })
    .from(shopOrders)
    .leftJoin(shopActions, eq(shopActions.orderId, shopOrders.id))
    .where(inArray(shopOrders.number, orders))
    .orderBy(asc(shopOrders.number));
  const found: Out[] = [];
  for (const number of new Set(rows.map((r) => r.order.number))) {
    const all = rows.filter((r) => r.order.number === number);
    const [{ order, byCase }] = all;
    if (!drafted && !byCase) continue;
    const mine = sent?.p.orderNumber === number ? sent : null;
    const cancelled = order.status === "cancelled";
    // Its own line says that the order is cancelled, and that gave all of it back.
    const byMe = cancelled && mine?.p.action === "cancel_order";
    const others = all.filter((r) => r.caseId !== caseId);
    const cancels = others.filter((r) => r.kind === "cancel_order");
    const saidOnly = (r: (typeof all)[number]) =>
      r.said && !(r.kind === "cancel_order" && cancelled);
    const refunds = others.filter(
      (r) =>
        r.counted &&
        (r.kind === "refund" || r.kind === "cancel_order") &&
        !(byMe && !r.caseId),
    );
    // More than all of the order is some of it twice.
    const upTo = (some: typeof refunds) =>
      Math.min(order.totalCents, sumOf(some));
    // The same money stands in the copied total and in the rows, so the larger of
    // the two counts.
    const own = all.filter((r) => r.caseId === caseId && r.kind === "refund");
    const known = Math.max(
      byMe ? 0 : order.refundedCents - sumOf(own),
      upTo(refunds.filter((r) => !saidOnly(r))),
    );
    const add = (
      action: Gave,
      much: number,
      how: "known" | "a person said so" = "known",
    ) => much > 0 && found.push({ order: number, how, action, much });
    if (!byMe)
      add(
        "cancel_order",
        cancelled ? 1 : cancels.length,
        cancels.every(saidOnly) && !cancelled ? "a person said so" : "known",
      );
    add("refund", known);
    add("refund", upTo(refunds) - known, "a person said so");
    add("store_credit", sumOf(others.filter((r) => r.kind === "store_credit")));
    add("replacement", others.filter((r) => r.kind === "replacement").length);
    if (!mine && order.misfit?.includes("refund_open"))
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
        }[o.action] + (o.how === "a person said so" ? " as a person said" : "");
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
