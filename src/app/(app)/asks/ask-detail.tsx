"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Arrival } from "@/api/arrival";
import type { Choice, Facts } from "@/asks/asks";
import { typed } from "@/asks/limits";
import type { OwnOrder } from "@/asks/queries";
import { Button } from "@/components/button";
import { actionNames, centsIn, didWhat, money, passesOn } from "@/lib/format";
import type { After } from "@/memory/save";
import type { Proposal } from "@/shop/actions";
import { doneByHand, firstInShopify } from "@/shop/by-hand";
import {
  mostCents,
  notLeft,
  ruledOut,
  takesAmount,
  takesLines,
} from "@/shop/left";
import type { Currency } from "@/shop/store";
import { SavePanel } from "../answers/answer-form";
import { ifLost, noReply } from "../answers/buttons";
import { decideAction, runSampleAction } from "./actions";
import { AmountField, Full, field, ReplyField } from "./fields";
import {
  FinishForm,
  filledFrom,
  notFilled,
  read,
  sameProposal,
} from "./finish";
import { type Going, useDesk, usePanelFocus } from "./keys";

type Action = Proposal["action"];
export type Shown = Proposal & { hash: string };

const amountOf = ({ amountCents }: Proposal, currency: Currency) =>
  amountCents === null ? "" : money(amountCents, currency);

/**
 * The button says what it does and how much, never just "Approve". `named` adds
 * the order, where a person chose it among several.
 */
function approveLabel(p: Proposal, named: boolean, currency: Currency) {
  const amount = amountOf(p, currency);
  const of = amount && ` of ${amount}`;
  const order = named && p.orderNumber !== null ? p.orderNumber : null;
  const on = order === null ? "" : ` for order ${order}`;
  return {
    refund: `Approve refund${of}${on}`,
    store_credit: `Approve store credit${of}${on}`,
    replacement: `Approve replacement${on}`,
    return_label: `Approve return label${on}`,
    cancel_order: `Approve cancelling${order === null ? "" : ` order ${order}`} and refunding${amount && ` ${amount}`}`,
    reply_only: "Approve reply",
  }[p.action];
}

function inWords(p: Proposal, cardLast4: string | null, currency: Currency) {
  const amount = amountOf(p, currency);
  const order = `order ${p.orderNumber}`;
  return {
    refund: `Refund ${amount} to ${cardLast4 ? `the card ending ${cardLast4}` : "the original payment method"}`,
    store_credit: `Give ${amount} in store credit`,
    replacement: `Send a replacement for ${order}`,
    return_label: `Send a return label for ${order}`,
    cancel_order: `Cancel ${order} and refund ${amount}`,
    reply_only: "Reply without changing anything",
  }[p.action];
}

type DoneOrder = Pick<OwnOrder, "status" | "totalCents" | "refundedCents"> & {
  lines: Pick<OwnOrder["lines"][number], "id" | "name" | "left">[];
};

/**
 * What a person reads above "Done in Shopify", before they go and do it. What
 * the server would refuse after that is said here instead.
 */
function beforeDone(
  p: Proposal,
  /** The order that it is chosen anew for. What was asked is not held to its own. */
  order: DoneOrder | null,
  { filled, ...said }: { filled: boolean; again: boolean; beside: boolean },
  currency: Currency,
) {
  if (!doneByHand(p.action)) return null;
  const most = order && mostCents(order, p.action);
  if (most !== null && (p.amountCents ?? 0) > most)
    return `At most ${money(most, currency)} can be given, which is what the order cost.`;
  if (!filled)
    return "Fill this in first. Then do it in Shopify and press this.";
  const never = order && ruledOut(order, p.action);
  if (never) return never;
  for (const line of order?.lines ?? []) {
    const wanted = p.lines
      .filter((l) => l.lineId === line.id)
      .reduce((sum, l) => sum + l.quantity, 0);
    if (wanted > line.left) return `${line.name} ${notLeft(line.left, wanted)}`;
  }
  return firstInShopify(
    p.action,
    amountOf(p, currency),
    said.again,
    said.beside,
  );
}

function going(
  { askId, caseId }: { askId: string; caseId: string },
  p: Proposal,
  arrived: Arrival,
  currency: Currency,
  byStaff: boolean,
): Going {
  const amount = amountOf(p, currency);
  // Staff who typed the ticket in also send its reply.
  const copyFrom = arrived === "typed" && caseId;
  if (byStaff)
    return {
      askId,
      doing: "Closing the case",
      stopped: "Take it back in Shopify too.",
      late: "Too late to undo.",
      copyFrom,
    };
  const [doing, stopped] = {
    refund: [`Refunding ${amount}`, "Nothing was refunded."],
    store_credit: [`Giving ${amount} in store credit`, "No credit was given."],
    replacement: ["Sending a replacement", "Nothing was sent."],
    return_label: ["Sending a return label", "Nothing was sent."],
    cancel_order: [
      `Cancelling order ${p.orderNumber}`,
      "The order wasn't cancelled.",
    ],
    // Of a ticket, the shop's own system or its staff does the sending.
    reply_only: arrived
      ? ["Closing the case with this reply", "The case was not closed."]
      : ["Sending the reply", "Nothing was sent."],
  }[p.action];
  return { askId, doing, stopped, copyFrom };
}

/** Whether a draft names what an action needs: a change adds no order and no item. */
const canBe = (draft: Proposal, a: Action) =>
  a === "reply_only" ||
  (draft.orderNumber !== null && (!takesLines(a) || draft.lines.length > 0));

export function Decide({
  askId,
  caseId,
  next,
  proposal,
  heading,
  byHand,
  inStore,
  order,
  before,
  beside,
  notTaken,
  wouldDo,
  cited,
  cardLast4,
  level,
  closed,
  onlyAPerson,
  orders,
  noOrder,
  currency,
  arrived,
  after,
}: {
  askId: string;
  caseId: string;
  next: string | null;
  proposal: Shown | null;
  /** What stands over the proposal. */
  heading: string;
  /** A person chose the proposal, so all of it can be chosen anew. */
  byHand: boolean;
  /** Of a connected store, where staff do some things in Shopify themselves. */
  inStore: boolean;
  /** The one it is about. */
  order: DoneOrder | null;
  /** What staff may have done in Shopify for this case before this was asked. */
  before: Action[];
  /** Something else of the case may be open, which would keep it open. */
  beside: boolean;
  /** Why it is not taken that staff did the proposal as it is, or null. */
  notTaken: string | null;
  wouldDo: string;
  /** The clauses the proposal rests on, each with its words. */
  cited: string[];
  /** Null when the order was paid in another way, or Shopify does not say. */
  cardLast4: string | null;
  level: 2 | 3;
  /** Why nobody can answer here, if so. */
  closed: string | null;
  /** Nobody would read an answer or a no, so neither is offered. */
  onlyAPerson: boolean;
  /** The sender's own, where a person chooses among them. */
  orders: OwnOrder[];
  /** Why there are none, where there could be. */
  noOrder: string | null;
  /** What the shop sells in. */
  currency: Currency;
  /** How the ticket came, which says who passes the reply on. */
  arrived: Arrival;
  /** The answer to save now that it is approved, or why there is none. */
  after: After | null;
}) {
  const desk = useDesk();
  const ids = useId();
  const [mode, setMode] = useState<"look" | "change" | "decline">("look");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [changes, setChanges] = useState<string[]>([]);
  const [stray, setStray] = useState(false);
  const [action, setAction] = useState<Action>(proposal?.action ?? "refund");
  const [amount, setAmount] = useState(
    proposal?.amountCents ? (proposal.amountCents / 100).toFixed(2) : "",
  );
  const [reply, setReply] = useState(proposal?.reply ?? "");
  const [reason, setReason] = useState("");
  const [amountProblem, setAmountProblem] = useState("");
  // The question put again is about the same proposal.
  const kept =
    desk.kept?.caseId === caseId && desk.kept.hash === proposal?.hash
      ? desk.kept.filled
      : null;
  const [filled, setFilled] = useState(
    () =>
      kept ??
      (byHand && proposal ? filledFrom(proposal, orders, currency) : notFilled),
  );
  const [tried, setTried] = useState(false);
  const why = useRef<HTMLTextAreaElement>(null);
  const toldAt = useRef(0);
  const H = level === 2 ? "h2" : "h3";

  useEffect(() => {
    if (mode === "decline") why.current?.focus();
  }, [mode]);

  const edited: Shown | null = proposal && {
    ...proposal,
    action,
    orderNumber: action === "reply_only" ? null : proposal.orderNumber,
    lines: takesLines(action) ? proposal.lines : [],
    // Nobody is sent $0: that is refused beside the field, like any odd amount.
    amountCents: takesAmount(action) ? centsIn(amount, currency) || null : null,
    reply,
  };
  /** Nobody drafted anything, and a person fills it in, or does so again. */
  const finishing = mode === "change" && (!proposal || byHand) && !closed;
  const finish = read(filled, orders, currency);
  const shown: Proposal | null = finishing
    ? finish.proposal
    : mode === "change" && edited
      ? edited
      : proposal;
  const changed =
    proposal !== null &&
    (finishing
      ? !sameProposal(finish.proposal, proposal)
      : mode === "change" &&
        (action !== proposal.action ||
          edited?.amountCents !== proposal.amountCents ||
          reply !== proposal.reply));

  const byStaff = inStore && shown !== null && doneByHand(shown.action);
  /** What was asked, but for its reply at most. It may be done by now. */
  const asked =
    proposal !== null &&
    shown !== null &&
    sameProposal({ ...shown, reply: proposal.reply }, proposal);
  const first =
    byStaff &&
    ((asked && notTaken) ||
      beforeDone(
        shown,
        finishing ? finish.order : asked ? null : order,
        {
          filled: finishing
            ? !Object.keys(finish.problems).length
            : reply.trim() !== "" &&
              (!takesAmount(shown.action) || shown.amountCents !== null),
          again: before.includes(shown.action),
          beside,
        },
        currency,
      ));
  // Nobody is sent to Shopify for what would then be refused here.
  const offered = shown !== null && !(byStaff && notTaken && !changed);

  /** The decision when it was taken. Otherwise says why not. */
  function result(r: Awaited<ReturnType<typeof decideAction>>) {
    if (r === "forbidden") return setProblem("Only approvers can answer.");
    if (r === "not_found")
      return setProblem("This ask is gone. Someone may have answered it.");
    if (r.ok) return r;
    if (r.why === "answered")
      setProblem(
        r.saidDone
          ? `${r.by} was first and ${didWhat(r.choice, proposal !== null, true)}.`
          : `${r.by} ${didWhat(r.choice, proposal !== null)} this first.`,
      );
    if (r.why === "stale")
      setProblem("This changed since you opened it. Look again, then decide.");
    if (r.why === "facts_changed") {
      setChanges(r.changes);
      if (finishing && proposal)
        desk.keep({
          caseId,
          hash: proposal.hash,
          filled: { ...filled, told: null },
        });
    }
    if (r.why === "order_changed" && filled.order !== null)
      tell(filled.order, r.facts, r.changes);
    if (r.why === "refused") setProblem(r.problem);
  }

  /** Says beside the order what changed on it, before anything is sent again. */
  function tell(order: number, facts: Facts, told: string[]) {
    toldAt.current = Date.now();
    // Another order may have been chosen while the answer was on its way.
    flushSync(() =>
      setFilled((f) => (f.order === order ? { ...f, facts, told } : f)),
    );
    document.getElementById(`${ids}-order`)?.focus();
  }

  async function send(c: Choice) {
    if (busy || !desk.online) return;
    setBusy(true);
    setProblem("");
    setChanges([]);
    const r = await decideAction(askId, c).catch(ifLost(null));
    setBusy(false);
    return r ? result(r) : setProblem(noReply);
  }

  async function approve() {
    // Nobody has read it yet: this is the end of a double press.
    if (!shown || Date.now() - toldAt.current < 1_000) return;
    if (finishing && finish.order && finish.changed)
      return tell(finish.order.number, finish.order.facts, []);
    if (filled.told) setFilled({ ...filled, told: null });
    const [wrong] = finishing ? Object.keys(finish.problems) : [];
    if (wrong) {
      // Said beside the field before the focus gets there.
      flushSync(() => setTried(true));
      return document.getElementById(`${ids}-${wrong}`)?.focus();
    }
    if (
      !finishing &&
      changed &&
      takesAmount(action) &&
      edited?.amountCents === null
    )
      return setAmountProblem("Use an amount like 42.00.");
    setAmountProblem("");
    const done = await send(
      proposal && !changed
        ? { choice: "approve", proposalHash: proposal.hash }
        : {
            choice: "change",
            proposal: shown,
            seenHash: proposal?.hash ?? "",
            facts: finishing ? filled.facts : null,
          },
    );
    if (!done) return;
    desk.keep(null);
    desk.decided(
      byStaff ? "Done in Shopify." : "Approved.",
      done.stay ? askId : next,
      going({ askId, caseId }, shown, arrived, currency, byStaff),
      done.stay,
    );
  }

  async function decline() {
    if (!reason.trim()) {
      setProblem("Say why, so the agent can try again.");
      return why.current?.focus();
    }
    if (await send({ choice: "decline", reason }))
      desk.decided(
        proposal ? "Declined. The agent will try again." : "Answer sent.",
        next,
      );
  }

  async function takeOver() {
    if (await send({ choice: "take_over" }))
      desk.decided("Taken over. Shepley stopped working on it.", next);
  }

  const off = busy || !desk.online;
  const answer = !onlyAPerson && (
    <Button
      kind={proposal || finishing ? "secondary" : "primary"}
      data-key="decline"
      onClick={() => setMode("decline")}
    >
      {proposal ? "Decline" : "Answer"}
    </Button>
  );
  return (
    <>
      {(shown || wouldDo) && (
        <section className="border-t border-line px-4 py-5 sm:px-6">
          <H className="font-semibold">
            {finishing ? "Finish it yourself" : heading}
          </H>
          {finishing ? (
            <FinishForm
              ids={ids}
              filled={filled}
              onFill={setFilled}
              orders={orders}
              noOrder={noOrder}
              currency={currency}
              arrived={arrived}
              tried={tried}
            />
          ) : mode === "change" && proposal && !closed ? (
            <div className="mt-3 grid gap-4 sm:max-w-md">
              <label className="block">
                Action
                <select
                  className={`mt-1 ${field}`}
                  value={action}
                  onChange={(e) => setAction(e.target.value as Action)}
                >
                  {Object.entries(actionNames)
                    .filter(([value]) => canBe(proposal, value as Action))
                    .map(([value, name]) => (
                      <option key={value} value={value}>
                        {name}
                      </option>
                    ))}
                </select>
              </label>
              {takesAmount(action) && (
                <AmountField
                  id={`${ids}-amount`}
                  currency={currency}
                  value={amount}
                  problem={amountProblem}
                  onChange={setAmount}
                />
              )}
              <ReplyField
                id={`${ids}-reply`}
                value={reply}
                note={arrived && passesOn[arrived]}
                onChange={setReply}
              />
            </div>
          ) : (
            <div className="mt-2">
              {shown ? (
                <>
                  <p className="tabular-nums">
                    {inWords(shown, cardLast4, currency)}
                    {byStaff && " in Shopify"}
                  </p>
                  {shown.reply.length > 140 ? (
                    <details className="group mt-2">
                      <summary className="flex min-h-11 cursor-pointer items-start gap-x-2">
                        <span className="line-clamp-2 group-open:line-clamp-none">
                          Reply: &ldquo;{shown.reply}&rdquo;
                        </span>
                        <span className="ml-auto shrink-0 text-carbon underline underline-offset-4 group-open:hidden">
                          Read all
                        </span>
                      </summary>
                    </details>
                  ) : (
                    <p className="mt-2">Reply: &ldquo;{shown.reply}&rdquo;</p>
                  )}
                </>
              ) : (
                <p>{wouldDo}</p>
              )}
            </div>
          )}
          {cited.length > 0 && (
            <ul className="mt-3 grid gap-1 text-sm text-slate">
              {cited.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
          )}
        </section>
      )}

      <div className="border-t border-line px-4 py-5 sm:px-6">
        {/* It stays once the question was put again, which takes a moment. */}
        {changes.length > 0 && (
          <div role="alert" className="mb-4">
            <p className="font-semibold">
              {byHand && proposal
                ? `Order ${proposal.orderNumber} changed while this waited, so nothing was sent.`
                : "The order changed while this waited."}
            </p>
            <ul className="mt-1 list-disc pl-5">
              {changes.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <p className="mt-1">
              It&rsquo;s being asked again with the new facts.
              {kept && " Press Change there: what you filled in is kept."}
            </p>
          </div>
        )}
        {closed ? (
          <p>{closed}</p>
        ) : (
          <>
            {problem && (
              <p role="alert" className="mb-4 text-red">
                {problem}
              </p>
            )}
            {mode === "decline" ? (
              <div className="grid gap-3 sm:max-w-md">
                <div>
                  <label className="block">
                    {proposal ? "Why not?" : "Your answer"}
                    <span className="block text-sm text-slate">
                      {proposal
                        ? "The agent reads this and tries again."
                        : "The agent reads this and carries on."}
                    </span>
                    <textarea
                      ref={why}
                      rows={3}
                      maxLength={typed.reason}
                      className={`mt-1 ${field}`}
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </label>
                  <Full text={reason} most={typed.reason} />
                </div>
                <div className="flex flex-wrap gap-3">
                  <Button onClick={decline} busy={off}>
                    {proposal ? "Decline" : "Send answer"}
                  </Button>
                  <Button kind="quiet" onClick={() => setMode("look")}>
                    Cancel
                  </Button>
                </div>
              </div>
            ) : (
              <>
                {first && (
                  <p
                    id={`${ids}-first`}
                    className="mb-4 max-w-prose tabular-nums"
                  >
                    {first}
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-3">
                  {offered && (
                    <Button
                      kind="primary"
                      // Its words can take two lines on a phone.
                      className="py-2"
                      data-key="approve"
                      data-by-staff={byStaff || undefined}
                      busy={off}
                      onClick={(e) => {
                        if (e.detail <= 1) approve();
                      }}
                      aria-describedby={`${ids}-${byStaff ? "first" : "hint"}`}
                      onKeyDown={(e) => {
                        if (e.ctrlKey || e.metaKey) return;
                        // What to do first is read out with it, so a press is
                        // meant. A key that is still held down is none.
                        if (byStaff) {
                          if (e.repeat) e.preventDefault();
                          return;
                        }
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setStray(true);
                        }
                      }}
                      onKeyUp={(e) =>
                        !byStaff && e.key === " " && e.preventDefault()
                      }
                    >
                      {byStaff
                        ? "Done in Shopify"
                        : approveLabel(shown, finishing || byHand, currency)}
                    </Button>
                  )}
                  {!proposal && !finishing && answer}
                  {/* One place for both, so the focus stays on it. */}
                  {mode === "change" ? (
                    <Button
                      kind="quiet"
                      onClick={() => {
                        setMode("look");
                        setTried(false);
                      }}
                    >
                      Cancel
                    </Button>
                  ) : (
                    <Button
                      kind={!proposal && onlyAPerson ? "primary" : "secondary"}
                      data-key="change"
                      onClick={() => setMode("change")}
                    >
                      {proposal ? "Change" : "Finish it yourself"}
                    </Button>
                  )}
                  {(proposal || finishing) && answer}
                  <Button
                    kind="quiet"
                    className="sm:ml-auto"
                    busy={off}
                    onClick={takeOver}
                  >
                    Take over
                  </Button>
                </div>
              </>
            )}
            {shown && !byStaff && (
              <p
                id={`${ids}-hint`}
                className={stray ? "mt-3 text-slate" : "sr-only"}
              >
                Press Ctrl+Enter or ⌘+Enter to approve.
              </p>
            )}
          </>
        )}
      </div>
      {after && "offer" in after && (
        <SavePanel
          askId={askId}
          offer={after.offer}
          next={next}
          level={level}
          hold={busy}
        />
      )}
      {after && "atLimit" in after && (
        <NothingToSave why={after.atLimit} next={next} hold={busy} />
      )}
    </>
  );
}

/** Where the answer to save would be, on an ask that a limit stopped first. */
function NothingToSave({
  why,
  next,
  hold,
}: {
  why: string;
  next: string | null;
  /** The decision is still on its way back, and would lead back here. */
  hold: boolean;
}) {
  const { moveOn } = useDesk();
  const words = usePanelFocus<HTMLParagraphElement>();
  return (
    <div className="border-t border-line px-4 py-5 sm:px-6">
      <p
        ref={words}
        tabIndex={-1}
        // Leaves room for the way on, which is below it.
        className="max-w-prose scroll-mt-32 scroll-mb-24 focus:outline-none"
      >
        {why}
      </p>
      <div className="mt-4 flex flex-wrap items-center gap-x-5 gap-y-2">
        <Button busy={hold} onClick={() => moveOn(next, null)}>
          Go on
        </Button>
        <Link
          href="/limits"
          prefetch={false}
          className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
        >
          Open Limits
        </Link>
      </div>
    </div>
  );
}

/** Starts the next sample case, and leads to it: it may close by itself. */
export function RunSample({ primary = false }: { primary?: boolean }) {
  const { moving, started } = useDesk();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<ReactNode>(null);
  async function run() {
    if (busy) return;
    setBusy(true);
    const made = await runSampleAction().catch(ifLost({ problem: noReply }));
    setBusy(false);
    if (!("problem" in made)) started();
    setNote(
      "problem" in made ? (
        <span data-problem>{made.problem}</span>
      ) : (
        <>
          {made.closes
            ? "Started. A saved answer covers this one, so it should close by itself."
            : "Started. If it needs a person, it will wait here."}{" "}
          <Link
            href={`/cases/${made.caseId}`}
            prefetch={false}
            className="text-carbon underline underline-offset-4 hover:no-underline"
          >
            Open the case
          </Link>
          {made.closes && " to see the answer used."}
        </>
      ),
    );
  }
  return (
    <div className="mt-4">
      <Button
        kind={primary ? "primary" : "secondary"}
        busy={busy || moving}
        onClick={run}
      >
        Run a sample case
      </Button>
      <output className="mt-2 block text-slate empty:mt-0">{note}</output>
    </div>
  );
}
