import {
  and,
  asc,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNull,
  sql,
} from "drizzle-orm";
import { arrival } from "@/api/arrival";
import type { Tx } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  proposals,
  shopCustomers,
  shopOrderLines,
  shopOrders,
  shopProducts,
} from "@/db/schema";
import { DELETED } from "@/lib/format";
import { bookOf } from "@/shop/book";
import { doneByHand } from "@/shop/by-hand";
import { leftOfLine } from "@/shop/left";
import { getOrder } from "@/shop/queries";
import { sentElsewhere, sentOf } from "@/shop/sent";
import { currencyIn, storeOf } from "@/shop/store";
import { SHOWN_DAYS } from "@/shopify/queries";
import {
  changedSince,
  type Facts,
  factsByOrder,
  factsOf,
  inTheWay,
  neverCopied,
  onlyAPerson,
  saidDone,
} from "./asks";
import { byHand } from "./by-hand";
import { NOT_ALL_BACK } from "./question";
import { citedWords } from "./words";

type CaseState = (typeof cases.$inferSelect)["state"];

/** No newer question about the same case: an older one was put again. */
const newest = sql`not exists (select 1 from asks later where later.case_id = ${asks.caseId} and later.created_at > ${asks.createdAt})`;

/** An ask that waits: unanswered, on a waiting case, in its newest form. For a query that joins all three. */
export const stillWaits = and(
  eq(cases.state, "waiting"),
  isNull(decisions.askId),
  newest,
);

/** Who wrote, for a query that joins the customers too. */
export const whoWrote = sql<string>`case when ${cases.blankedAt} is null then coalesce(${shopCustomers.name}, ${cases.fromEmail}) else ${DELETED} end`;

/**
 * What waits on a person, oldest first.
 * ponytail: all of it, without pages. A ticket is only taken while the open
 * cases and the closed ones of the month are below the plan's number, so at most
 * 250 of these came in as tickets. Samples count nowhere: a person presses for
 * each, and nothing bounds them in a shop that is not a guest's. If a shop ever
 * piles them up, a limit belongs on the samples.
 */
export async function openAsks(tx: Tx) {
  return tx
    .select({
      id: asks.id,
      question: asks.question,
      createdAt: asks.createdAt,
      customer: whoWrote,
    })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .leftJoin(decisions, eq(decisions.askId, asks.id))
    .where(stillWaits)
    .orderBy(asc(asks.createdAt), asc(asks.id));
}
/** How many of them there are. */
export async function stillWaiting(tx: Tx): Promise<number> {
  const [{ n }] = await tx
    .select({ n: count() })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .leftJoin(decisions, eq(decisions.askId, asks.id))
    .where(stillWaits);
  return n;
}
export type OpenAsk = Awaited<ReturnType<typeof openAsks>>[number];

/** Goes on after this row, by the time of its table and then by its id. */
const beyond = (
  table: typeof asks | typeof cases,
  after: string | undefined,
  which: "older" | "newer",
) =>
  after === undefined
    ? undefined
    : // Compared in the database: a Date keeps milliseconds, Postgres keeps
      // microseconds.
      sql`(${table.createdAt}, ${table.id}) ${sql.raw(which === "older" ? "<" : ">")} (select p.created_at, p.id from ${table} p where p.id = ${after})`;

/**
 * The same questions, so many of them after this one, with why each was asked and
 * what was proposed. In a query of its own, as the page reads all there are.
 */
export const waitingAsks = async (
  tx: Tx,
  { most, after }: { most: number; after?: string },
) =>
  tx
    .select({
      id: asks.id,
      caseId: asks.caseId,
      rule: asks.rule,
      question: asks.question,
      createdAt: asks.createdAt,
      customer: whoWrote,
      action: proposals.action,
      amountCents: proposals.amountCents,
      orderNumber: proposals.orderNumber,
    })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .leftJoin(decisions, eq(decisions.askId, asks.id))
    .leftJoin(proposals, eq(proposals.id, asks.proposalId))
    .where(and(stillWaits, beyond(asks, after, "newer")))
    .orderBy(asc(asks.createdAt), asc(asks.id))
    .limit(most);

/** So many cases, the newest first, with what was proposed last. */
export const newestCases = async (
  tx: Tx,
  { state, most, after }: { state?: CaseState; most: number; after?: string },
) =>
  tx
    .select({
      id: cases.id,
      state: cases.state,
      subject: cases.subject,
      createdAt: cases.createdAt,
      customer: whoWrote,
      amountCents: sql<
        number | null
      >`(select ${proposals.amountCents} from ${proposals} where ${proposals.caseId} = ${cases.id} order by ${proposals.createdAt} desc limit 1)`,
      costMicros: sql<number>`(select coalesce(sum(${caseEvents.costMicros}), 0)::int from ${caseEvents} where ${caseEvents.caseId} = ${cases.id})`,
    })
    .from(cases)
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .where(and(state && eq(cases.state, state), beyond(cases, after, "older")))
    .orderBy(desc(cases.createdAt), desc(cases.id))
    .limit(most);

/** Whether this shop has ever stopped to ask, which tells first run from empty. */
export async function everAsked(tx: Tx): Promise<boolean> {
  const [any] = await tx.select({ id: asks.id }).from(asks).limit(1);
  return Boolean(any);
}

/** An order a person can choose for a ticket that nobody drafted. */
export type OwnOrder = {
  number: number;
  status: (typeof shopOrders.$inferSelect)["status"];
  orderedOn: Date;
  totalCents: number;
  refundedCents: number;
  /** Sent back with the choice, so the server sees whether they still hold. */
  facts: Facts;
  /** What keeps Shepley itself from working on it, in sentences. */
  inTheWay: string[];
  /** What other cases sent on it that can still turn up, in sentences. */
  elsewhere: string[];
  lines: {
    id: string;
    name: string;
    quantity: number;
    /** How many earlier refunds and replacements left. */
    left: number;
    /** What was paid for one. */
    paidCents: number;
  }[];
};

/**
 * At most 20 orders of one customer: the one `chosen` before, those `text`
 * names, then the newest. Those that Shopify shows no more come last: only what
 * staff do there themselves can be about one.
 */
export async function ordersToChoose(
  tx: Tx,
  customerId: string,
  text: string,
  chosen: number | null,
) {
  const named = (text.match(/(?<!\d)\d{4,6}(?!\d)/g) ?? []).map(Number);
  return tx
    .select()
    .from(shopOrders)
    .where(eq(shopOrders.customerId, customerId))
    .orderBy(
      ...(chosen === null ? [] : [desc(eq(shopOrders.number, chosen))]),
      asc(shopOrders.hidden),
      // Without a number this is the constant false, which Postgres cannot sort by.
      ...(named.length ? [desc(inArray(shopOrders.number, named))] : []),
      desc(shopOrders.number),
    )
    .limit(20);
}

/** Those orders with all that the form shows of them. */
async function ownOrders(
  tx: Tx,
  caseId: string,
  customerId: string,
  text: string,
  chosen: number | null,
): Promise<OwnOrder[]> {
  const orders = await ordersToChoose(tx, customerId, text, chosen);
  const ids = orders.map((o) => o.id);
  const lines = await tx
    .select({
      id: shopOrderLines.id,
      orderId: shopOrderLines.orderId,
      name: shopProducts.name,
      quantity: shopOrderLines.quantity,
      paidCents: shopOrderLines.unitCents,
    })
    .from(shopOrderLines)
    .innerJoin(
      shopProducts,
      and(
        eq(shopProducts.workspaceId, shopOrderLines.workspaceId),
        eq(shopProducts.id, shopOrderLines.productId),
      ),
    )
    .where(inArray(shopOrderLines.orderId, ids))
    .orderBy(asc(shopOrderLines.id));
  const all = await factsByOrder(tx, orders);
  const others = await sentElsewhere(
    tx,
    caseId,
    orders.map((o) => o.number),
  );
  return orders.flatMap((order) => {
    const facts = all.get(order.id);
    if (!facts) return [];
    const settled = new Map(Object.entries(facts.settled));
    return {
      number: order.number,
      status: order.status,
      orderedOn: order.orderedAt,
      totalCents: order.totalCents,
      refundedCents: order.refundedCents,
      facts,
      inTheWay: inTheWay(order.number, facts),
      elsewhere: others
        .filter((o) => o.number === order.number)
        .map((o) => o.says),
      lines: lines
        .filter((l) => l.orderId === order.id)
        .map(({ orderId: _, ...l }) => ({
          ...l,
          left: leftOfLine(order, l, settled),
        })),
    };
  });
}

/** Why a store has no order to choose, in a sentence. */
export const noneInStore = {
  none: `Shopify shows no order of this customer from the last ${SHOWN_DAYS} days.`,
  nobody:
    "Shopify knows no customer with this address, so there is no order to change.",
  down: "The orders could not be copied from Shopify, so they are not known.",
  gone: "Shopify no longer lets Shepley in, so the orders are not known.",
};

/** The same in a sample shop. */
async function whyNoOrder(
  tx: Tx,
  { customerId, fromEmail }: { customerId: string | null; fromEmail: string },
): Promise<string> {
  if (customerId)
    return "This customer has no orders, so there is none to change.";
  const same = await tx.$count(
    shopCustomers,
    sql`lower(${shopCustomers.email}) = lower(${fromEmail})`,
  );
  return same > 1
    ? "Two customers have this address, so it is not clear whose order this is."
    : "This address belongs to no customer, so there is no order to change.";
}

/** What staff could already say on this case that they did in Shopify. */
async function mayBeDone(
  tx: Tx,
  { id, caseId }: { id: string; caseId: string },
) {
  const kinds = await tx
    .selectDistinct({ action: proposals.action })
    .from(proposals)
    .where(
      and(
        eq(proposals.caseId, caseId),
        sql`(exists (select 1 from ${asks} where ${asks.proposalId} = ${proposals.id} and ${asks.id} <> ${id}) or exists (select 1 from ${decisions} where ${decisions.proposalId} = ${proposals.id} and ${decisions.askId} <> ${id}))`,
      ),
    );
  return kinds.map((k) => k.action).filter(doneByHand);
}

/**
 * One ask with what a person needs to answer it. For an `approver` it holds the
 * sender's orders too, where no draft was the crew's and it still waits.
 */
export async function askDetail(tx: Tx, askId: string, approver = false) {
  if (!/^[\w-]{1,80}$/.test(askId)) return null;
  const [row] = await tx
    .select({
      ask: asks,
      state: cases.state,
      blankedAt: cases.blankedAt,
      subject: cases.subject,
      message: cases.message,
      reported: cases.createdAt,
      customerId: cases.customerId,
      copiedAt: shopCustomers.copiedAt,
      fromEmail: cases.fromEmail,
      arrived: arrival,
      customer: whoWrote,
    })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .where(eq(asks.id, askId));
  if (!row) return null;
  const { ask } = row;
  const [proposal] = ask.proposalId
    ? await tx.select().from(proposals).where(eq(proposals.id, ask.proposalId))
    : [];
  const [decision] = await tx
    .select()
    .from(decisions)
    .where(eq(decisions.askId, askId));
  const [newer] = await tx
    .select({ id: asks.id })
    .from(asks)
    // Compared in the database: a Date keeps milliseconds, Postgres keeps microseconds.
    .where(
      and(
        eq(asks.caseId, ask.caseId),
        gt(
          asks.createdAt,
          sql`(select created_at from asks a where a.id = ${askId})`,
        ),
      ),
    )
    .orderBy(sql`${asks.createdAt} desc`)
    .limit(1);
  // A reply can rest on an order that it does not name. Then the facts do.
  const about =
    proposal?.orderNumber ?? (ask.facts as Facts | null)?.orderNumber ?? null;
  const found = about === null ? null : await getOrder(tx, about);
  const facts = found && (await factsOf(tx, ask.caseId, found.number));
  const order = facts && {
    ...found,
    facts,
    inTheWay: inTheWay(found.number, facts),
    /** What other cases sent on it that can still turn up, in sentences. */
    elsewhere: (await sentElsewhere(tx, ask.caseId, [found.number])).map(
      (o) => o.says,
    ),
  };
  const cited = proposal
    ? citedWords(proposal.clauses, await bookOf(tx, ask.caseId))
    : [];
  const store = await storeOf(tx);
  const open = !decision && !newer && row.state === "waiting";
  const own = await byHand(tx, proposal);
  const canFinish = approver && open && (!proposal || own);
  const orders =
    canFinish && row.customerId
      ? await ownOrders(
          tx,
          ask.caseId,
          row.customerId,
          `${row.subject} ${row.message}`,
          proposal?.orderNumber ?? null,
        )
      : [];
  const unasked =
    open && store !== null && (await neverCopied(tx, ask.caseId, ask.rule));
  const none = () => {
    if (!store) return whyNoOrder(tx, row);
    if (unasked) return noneInStore.down;
    return row.customerId ? noneInStore.none : noneInStore.nobody;
  };
  return {
    ...row,
    proposal: proposal ?? null,
    /** Whether a person chose the proposal on a ticket nobody had drafted. */
    byHand: own,
    decision: decision ?? null,
    /** Whether that decision was their word that it is done in Shopify. */
    saidDone: await saidDone(tx, decision),
    newer: newer?.id ?? null,
    /** Whether it still waits for its answer. */
    open,
    /** Whether an answer or a no would be read by nobody. */
    onlyAPerson: await onlyAPerson(tx, ask.caseId),
    orders,
    noOrder:
      canFinish && orders.every((o) => o.facts.hidden) ? await none() : null,
    /** Whether Shopify may not have been asked about who wrote. */
    unasked,
    order,
    /** What every amount of it is in. */
    currency: currencyIn(store),
    /** Whether it is about a connected store, where staff do some things themselves. */
    inStore: store !== null,
    /** What staff may have done there for this case before this was asked. */
    before: store ? await mayBeDone(tx, ask) : [],
    /** Whether a copy found what is asked about, so that it surely went out. */
    shown:
      open &&
      ask.rule === "in_doubt" &&
      (await sentOf(tx, ask.caseId))?.written === true,
    /**
     * Whether what is asked about is a cancellation that was found, by whoever it
     * was, and its money may not all be back or on its way.
     */
    owing:
      open &&
      ask.rule === "in_doubt" &&
      proposal?.action === "cancel_order" &&
      (ask.found.some((line) => line.endsWith(NOT_ALL_BACK)) ||
        (order?.facts.status === "cancelled" &&
          order.refundedCents < order.totalCents &&
          !order.misfit?.includes("refund_open"))),
    /** Whether something else of the case may be open, which keeps it open too. */
    beside:
      (await tx.$count(
        asks,
        and(eq(asks.caseId, ask.caseId), eq(asks.rule, "not_closed")),
      )) > 0,
    /**
     * What is not as it was when this was asked, while it waits. Null in a sample
     * shop, where only Shepley changes an order.
     */
    changes:
      open && store
        ? await changedSince(
            tx,
            ask.caseId,
            ask.facts,
            proposal?.orderNumber ?? null,
          )
        : null,
    cited,
  };
}
export type AskDetail = NonNullable<Awaited<ReturnType<typeof askDetail>>>;
