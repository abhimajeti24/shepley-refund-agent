"use client";

import { useEffect, useRef } from "react";
import type { OwnOrder } from "@/asks/queries";
import {
  actionNames,
  centsIn,
  day,
  dollars,
  passesOn,
  statusWords,
} from "@/lib/format";
import type { Proposal } from "@/shop/actions";
import {
  mostCents,
  possible,
  ruledOut,
  takesAmount,
  takesLines,
} from "@/shop/left";
import { AmountField, field, Problem, ReplyField } from "./fields";

type Action = Proposal["action"];

/** What a person has put into the form so far. */
export type Filled = {
  action: Action;
  /** The number of the order. */
  order: number | null;
  /** What that order looked like when it was chosen, by `stateOf`. */
  seen: string;
  /** Whether it was just said that the order changed. */
  told: boolean;
  /** How many of each line, by its id. */
  quantities: Record<string, number>;
  /** As typed. Null until then: it follows the items. */
  amount: string | null;
  reply: string;
};
export const notFilled: Filled = {
  action: "reply_only",
  order: null,
  seen: "",
  told: false,
  quantities: {},
  amount: null,
  reply: "",
};
/** What a person rested on when they chose an order, to compare. */
export const stateOf = (o: OwnOrder) =>
  JSON.stringify([
    o.status,
    o.totalCents,
    o.refundedCents,
    o.lines.map((l) => [l.id, l.left]),
  ]);

/** By field, in the order of the form. */
type Problems = {
  order?: string;
  items?: string;
  amount?: string;
  reply?: string;
};

const chosenOf = (filled: Filled, orders: OwnOrder[]) =>
  orders.find((o) => o.number === filled.order);

/**
 * What the form says as it stands: the proposal it would send, and what is
 * wrong with it. Read against the orders as they are now, which the page reads
 * again every few seconds. `changed` when the chosen one is not as it was: then
 * items may be gone here that the amount and the reply still count, so nothing
 * is sent until a person was told.
 */
export function read(filled: Filled, orders: OwnOrder[]) {
  const { action, reply } = filled;
  // A reply names no order, whatever was chosen before.
  const chosen = action !== "reply_only" && chosenOf(filled, orders);
  const changed = !!chosen && stateOf(chosen) !== filled.seen;
  const order = chosen && possible(chosen, action) ? chosen : null;
  const items = (order && takesLines(action) ? order.lines : [])
    .map((l) => ({ ...l, many: manyOf(filled, l) }))
    .filter((l) => l.many > 0);
  const paid = items.reduce((sum, l) => sum + l.many * l.paidCents, 0);
  const most = order ? mostCents(order, action) : 0;
  const amount =
    filled.amount ??
    (action === "refund" && paid
      ? (Math.min(paid, most) / 100).toFixed(2)
      : "");
  const moves = order !== null && takesAmount(action);
  const amountCents = !moves
    ? null
    : action === "cancel_order"
      ? most
      : // Nobody is sent $0.
        centsIn(amount) || null;

  const problems: Problems = {};
  if (action !== "reply_only" && !order) problems.order = "Choose an order.";
  if (order && takesLines(action) && !items.length)
    problems.items = "Choose at least one item.";
  // Without an item there is no amount yet, and one problem says so.
  if (moves && amountCents === null && !(problems.items && !filled.amount))
    problems.amount = "Use an amount like 42.00.";
  if (moves && amountCents !== null && amountCents > most)
    problems.amount =
      action === "refund"
        ? `At most ${dollars(most)} is left to refund.`
        : `At most ${dollars(most)} can be given, which is what the order cost.`;
  if (!reply.trim()) problems.reply = "Write the reply first.";

  const proposal: Proposal = {
    action,
    orderNumber: order?.number ?? null,
    lines: items.map((l) => ({ lineId: l.id, quantity: l.many })),
    amountCents,
    clauses: [],
    reply,
  };
  return { order, changed, amount, proposal, problems };
}
/** Takes the order as it is now, and says that it changed. */
export function lookAgain(filled: Filled, orders: OwnOrder[]): Filled {
  const now = chosenOf(filled, orders);
  return { ...filled, seen: now ? stateOf(now) : "", told: true };
}

const byLine = ({ lines }: Proposal) => {
  const many: Record<string, number> = {};
  for (const l of lines) many[l.lineId] = (many[l.lineId] ?? 0) + l.quantity;
  return many;
};
/** Whether two would do and say the same. The items can come in any order. */
export const sameProposal = (a: Proposal, b: Proposal) => {
  const [x, y] = [a, b].map((p) =>
    JSON.stringify([
      p.action,
      p.orderNumber,
      p.amountCents,
      p.reply,
      Object.entries(byLine(p)).sort(),
    ]),
  );
  return x === y;
};

/** The form filled with what a person chose before. */
export function filledFrom(p: Proposal, orders: OwnOrder[]): Filled {
  const follows: Filled = {
    action: p.action,
    order: p.orderNumber,
    seen: "",
    told: false,
    quantities: byLine(p),
    amount: null,
    reply: p.reply,
  };
  const filled =
    p.amountCents === read(follows, orders).proposal.amountCents
      ? follows
      : { ...follows, amount: ((p.amountCents ?? 0) / 100).toFixed(2) };
  const now = chosenOf(filled, orders);
  // What no longer fits its order is not dropped without a word.
  return now && sameProposal(read(filled, orders).proposal, p)
    ? { ...filled, seen: stateOf(now) }
    : filled;
}
const manyOf = ({ quantities }: Filled, l: OwnOrder["lines"][number]) =>
  Math.min(quantities[l.id] ?? 0, l.left);

const list = new Intl.ListFormat("en-GB");
/** Said once, beside an order that is not as it was when it was chosen. */
function toldOf({ action, order }: Filled, still: boolean) {
  const changed = `Order ${order} changed since you filled this in`;
  const again = [
    ...(takesLines(action) ? ["the items"] : []),
    ...(takesAmount(action) ? ["the amount"] : []),
    "the reply",
  ];
  return still
    ? `${changed}. Look again at ${list.format(again)}.`
    : `${changed}, and it can't take this now. Choose another one.`;
}

/** Said of an action that none of the orders can take. */
const none: Record<Action, string> = {
  refund: "nothing left to refund",
  store_credit: "nothing was paid",
  replacement: "nothing left to replace",
  return_label: "nothing to send back",
  cancel_order: "nothing left to cancel",
  reply_only: "",
};

/**
 * The fields for a ticket nobody drafted, also once a person filled them and
 * stopped it. What cannot be done cannot be chosen.
 */
export function FinishForm({
  ids,
  filled,
  onFill,
  orders,
  noOrder,
  viaApi,
  tried,
}: {
  /** Each field's id is this with its name. */
  ids: string;
  filled: Filled;
  onFill: (filled: Filled) => void;
  orders: OwnOrder[];
  /** Why there is no order to choose, if there is none. */
  noOrder: string | null;
  viaApi: boolean;
  /** Whether it was sent once, so that what is wrong is said. */
  tried: boolean;
}) {
  const { action } = filled;
  const now = read(filled, orders);
  const { order, amount } = now;
  const problems = tried ? now.problems : {};
  const said = filled.told ? toldOf(filled, order !== null) : problems.order;
  const first = useRef<HTMLSelectElement>(null);
  // The button that opened it is below, and is Cancel now.
  useEffect(() => first.current?.focus(), []);
  const fill = (part: Partial<Filled>) => onFill({ ...filled, ...part });

  return (
    <div className="mt-3 grid gap-4 sm:max-w-md">
      <div>
        <label htmlFor={`${ids}-action`} className="block">
          Action
        </label>
        <select
          ref={first}
          id={`${ids}-action`}
          className={`mt-1 ${field}`}
          value={action}
          onChange={(e) => fill({ action: e.target.value as Action })}
          aria-describedby={noOrder ? `${ids}-no-order` : undefined}
        >
          {(Object.keys(actionNames) as Action[]).map((a) => {
            if (a === "reply_only") return option(a, actionNames[a]);
            if (!orders.length) return null;
            return orders.some((o) => possible(o, a))
              ? option(a, actionNames[a])
              : option(a, `${actionNames[a]} (${none[a]})`, true);
          })}
        </select>
        {noOrder && (
          <p id={`${ids}-no-order`} className="mt-1 text-sm text-slate">
            {noOrder}
          </p>
        )}
      </div>

      {action !== "reply_only" && (
        <div>
          <label htmlFor={`${ids}-order`} className="block">
            Order
          </label>
          <select
            id={`${ids}-order`}
            className={`mt-1 ${field} tabular-nums`}
            value={order?.number ?? ""}
            onChange={(e) => {
              const to = orders.find(
                (o) => o.number === Number(e.target.value),
              );
              fill({
                order: to?.number ?? null,
                seen: to ? stateOf(to) : "",
                told: false,
                // One typed for another order says nothing about this one.
                amount: null,
              });
            }}
            aria-invalid={said && !order ? true : undefined}
            aria-describedby={
              [said && `${ids}-order-problem`, order && `${ids}-order-note`]
                .filter(Boolean)
                .join(" ") || undefined
            }
          >
            {option("", "Choose an order")}
            {orders.map((o) =>
              option(o.number, orderInWords(o, action), !possible(o, action)),
            )}
          </select>
          {order && (
            <p
              id={`${ids}-order-note`}
              className="mt-1 text-sm text-slate tabular-nums"
            >
              {dollars(order.totalCents)} paid
              {order.refundedCents > 0 &&
                `, ${dollars(order.refundedCents)} refunded before`}
            </p>
          )}
          <Problem of={`${ids}-order`} text={said} />
        </div>
      )}

      {order && takesLines(action) && (
        <Items
          id={`${ids}-items`}
          order={order}
          filled={filled}
          problem={problems.items}
          onChoose={(line, many) =>
            fill({ quantities: { ...filled.quantities, [line]: many } })
          }
        />
      )}

      {order &&
        takesAmount(action) &&
        (action === "cancel_order" ? (
          <div>
            <p>Amount</p>
            <p className="mt-1 tabular-nums">
              {dollars(mostCents(order, action))}, all that is left on the order
            </p>
          </div>
        ) : (
          <AmountField
            id={`${ids}-amount`}
            value={amount}
            problem={problems.amount}
            onChange={(text) => fill({ amount: text })}
          />
        ))}

      <ReplyField
        id={`${ids}-reply`}
        value={filled.reply}
        problem={problems.reply}
        note={viaApi ? passesOn : null}
        onChange={(reply) => fill({ reply })}
      />
    </div>
  );
}

const option = (value: string | number, text: string, disabled = false) => (
  <option key={value} value={value} disabled={disabled}>
    {text}
  </option>
);

/** Its state says why it cannot be chosen, unless all of it was settled before. */
const orderInWords = (o: OwnOrder, action: Action) =>
  [
    o.number,
    day(o.orderedOn),
    statusWords[o.status],
    ...(possible(o, action) || ruledOut(o, action) || o.status === "cancelled"
      ? []
      : [none[action]]),
  ].join(" · ");

/** How many of each item, up to what is left of it. */
function Items({
  id,
  order,
  filled,
  problem,
  onChoose,
}: {
  id: string;
  order: OwnOrder;
  filled: Filled;
  problem?: string;
  onChoose: (line: string, many: number) => void;
}) {
  // The one that takes the focus when none was chosen.
  const first = order.lines.find((l) => l.left > 0);
  return (
    <fieldset>
      <legend>Items</legend>
      <ul className="mt-1 divide-y divide-line border-y border-line">
        {order.lines.map((l) => {
          const own = l === first ? id : `${id}-${l.id}`;
          return (
            <li
              key={l.id}
              className="flex items-center justify-between gap-x-4 py-2"
            >
              <div className="min-w-0">
                <label htmlFor={l.left ? own : undefined} className="block">
                  {l.name}
                </label>
                <p
                  id={`${own}-note`}
                  className="text-sm text-slate tabular-nums"
                >
                  {dollars(l.paidCents)} each, {l.left} of {l.quantity} left
                </p>
              </div>
              {l.left > 0 && (
                <div className="w-20 shrink-0">
                  <select
                    id={own}
                    className={`${field} tabular-nums`}
                    value={manyOf(filled, l)}
                    onChange={(e) => onChoose(l.id, Number(e.target.value))}
                    aria-invalid={problem ? true : undefined}
                    aria-describedby={
                      problem ? `${id}-problem ${own}-note` : `${own}-note`
                    }
                  >
                    {Array.from({ length: l.left + 1 }, (_, n) =>
                      option(n, String(n)),
                    )}
                  </select>
                </div>
              )}
            </li>
          );
        })}
      </ul>
      <Problem of={id} text={problem} />
    </fieldset>
  );
}
