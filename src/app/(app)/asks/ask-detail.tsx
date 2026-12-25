"use client";

import Link from "next/link";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { Choice } from "@/asks/asks";
import { typed } from "@/asks/limits";
import { Button } from "@/components/button";
import { actionNames, centsIn, dollars, verbs } from "@/lib/format";
import type { After } from "@/memory/save";
import { SavePanel } from "../answers/answer-form";
import { ifLost, noReply } from "../answers/buttons";
import { decideAction, runSampleAction } from "./actions";
import { type Going, useDesk, usePanelFocus } from "./keys";

type Action =
  | "refund"
  | "store_credit"
  | "replacement"
  | "return_label"
  | "cancel_order"
  | "reply_only";
export type Shown = {
  action: Action;
  orderNumber: number | null;
  lines: { lineId: string; quantity: number }[];
  amountCents: number | null;
  clauses: string[];
  reply: string;
  hash: string;
};

const movesMoney = (a: Action) =>
  a === "refund" || a === "store_credit" || a === "cancel_order";
const money = (cents: number | null) => (cents === null ? "" : dollars(cents));

/** The button says what it does and how much, never just "Approve". */
function approveLabel(p: Shown) {
  const amount = p.amountCents === null ? "" : ` of ${dollars(p.amountCents)}`;
  return {
    refund: `Approve refund${amount}`,
    store_credit: `Approve store credit${amount}`,
    replacement: "Approve replacement",
    return_label: "Approve return label",
    cancel_order: `Approve cancelling and refunding${amount && ` ${money(p.amountCents)}`}`,
    reply_only: "Approve reply",
  }[p.action];
}

function inWords(p: Shown, cardLast4: string | null) {
  const order = `order ${p.orderNumber}`;
  return {
    refund: `Refund ${money(p.amountCents)} to the card ending ${cardLast4 ?? "on file"}`,
    store_credit: `Give ${money(p.amountCents)} in store credit`,
    replacement: `Send a replacement for ${order}`,
    return_label: `Send a return label for ${order}`,
    cancel_order: `Cancel ${order} and refund ${money(p.amountCents)}`,
    reply_only: "Reply without changing anything",
  }[p.action];
}

function going(askId: string, p: Shown): Going {
  const [doing, stopped] = {
    refund: [`Refunding ${money(p.amountCents)}`, "Nothing was refunded."],
    store_credit: [
      `Giving ${money(p.amountCents)} in store credit`,
      "No credit was given.",
    ],
    replacement: ["Sending a replacement", "Nothing was sent."],
    return_label: ["Sending a return label", "Nothing was sent."],
    cancel_order: [
      `Cancelling order ${p.orderNumber}`,
      "The order wasn't cancelled.",
    ],
    reply_only: ["Sending the reply", "Nothing was sent."],
  }[p.action];
  return { askId, doing, stopped };
}

const field =
  "mt-1 block w-full rounded-sm border border-slate bg-paper px-3 py-2.5 text-ink";

export function Decide({
  askId,
  next,
  proposal,
  wouldDo,
  cited,
  cardLast4,
  level,
  closed,
  onlyTakeOver,
  after,
}: {
  askId: string;
  next: string | null;
  proposal: Shown | null;
  wouldDo: string;
  /** The clauses the proposal rests on, each with its words. */
  cited: string[];
  cardLast4: string | null;
  level: 2 | 3;
  /** Why nobody can answer here, if so. */
  closed: string | null;
  /** No answer would carry this case on, so none is offered. */
  onlyTakeOver: boolean;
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
  const why = useRef<HTMLTextAreaElement>(null);
  const H = level === 2 ? "h2" : "h3";

  useEffect(() => {
    if (mode === "decline") why.current?.focus();
  }, [mode]);

  const edited: Shown | null = proposal && {
    ...proposal,
    action,
    orderNumber: action === "reply_only" ? null : proposal.orderNumber,
    lines: ["refund", "replacement", "return_label"].includes(action)
      ? proposal.lines
      : [],
    // Nobody is sent $0: that is refused beside the field, like any odd amount.
    amountCents: movesMoney(action) ? centsIn(amount) || null : null,
    reply,
  };
  const changed =
    mode === "change" &&
    edited !== null &&
    proposal !== null &&
    (edited.action !== proposal.action ||
      edited.amountCents !== proposal.amountCents ||
      edited.reply !== proposal.reply);
  const shown = mode === "change" && edited ? edited : proposal;

  /** The decision when it was taken. Otherwise says why not. */
  function result(r: Awaited<ReturnType<typeof decideAction>>) {
    if (r === "forbidden") return setProblem("Only approvers can answer.");
    if (r === "not_found")
      return setProblem("This ask is gone. Someone may have answered it.");
    if (r.ok) return r;
    if (r.why === "answered")
      setProblem(`${r.by} ${verbs[r.choice]} this first.`);
    if (r.why === "stale")
      setProblem("This changed since you opened it. Look again, then decide.");
    if (r.why === "facts_changed") setChanges(r.changes);
    if (r.why === "refused") setProblem(r.problem);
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
    if (!proposal || !shown) return;
    if (changed && movesMoney(action) && edited?.amountCents === null)
      return setAmountProblem("Use an amount like 42.00.");
    setAmountProblem("");
    const done = await send(
      changed && edited
        ? { choice: "change", proposal: edited, seenHash: proposal.hash }
        : { choice: "approve", proposalHash: proposal.hash },
    );
    if (done)
      desk.decided(
        "Approved.",
        done.stay ? askId : next,
        going(askId, shown),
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
  return (
    <>
      <section className="border-t border-line px-4 py-5 sm:px-6">
        <H className="font-semibold">What I&rsquo;d do</H>
        {mode === "change" && edited && !closed ? (
          <div className="mt-3 grid gap-4 sm:max-w-md">
            <label className="block">
              Action
              <select
                className={field}
                value={action}
                onChange={(e) => setAction(e.target.value as Action)}
              >
                {Object.entries(actionNames).map(([value, name]) => (
                  <option key={value} value={value}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {movesMoney(action) && (
              <div>
                <label htmlFor={`${ids}-amount`} className="block">
                  Amount
                </label>
                <div className="relative mt-1">
                  <span
                    aria-hidden
                    className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate"
                  >
                    $
                  </span>
                  <input
                    id={`${ids}-amount`}
                    inputMode="decimal"
                    autoComplete="off"
                    value={amount}
                    onChange={(e) => setAmount(e.target.value)}
                    aria-invalid={amountProblem ? true : undefined}
                    aria-describedby={
                      amountProblem ? `${ids}-amount-problem` : undefined
                    }
                    className={`${field} mt-0 min-h-11 pl-7 tabular-nums`}
                  />
                </div>
                {amountProblem && (
                  <p id={`${ids}-amount-problem`} className="mt-1 text-red">
                    {amountProblem}
                  </p>
                )}
              </div>
            )}
            <div>
              <label className="block">
                Reply
                <textarea
                  rows={5}
                  maxLength={typed.reply}
                  className={field}
                  value={reply}
                  onChange={(e) => setReply(e.target.value)}
                />
              </label>
              <Full text={reply} most={typed.reply} />
            </div>
          </div>
        ) : (
          <div className="mt-2">
            {shown ? (
              <>
                <p className="tabular-nums">{inWords(shown, cardLast4)}</p>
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

      <div className="border-t border-line px-4 py-5 sm:px-6">
        {closed ? (
          <p>{closed}</p>
        ) : (
          <>
            {problem && (
              <p role="alert" className="mb-4 text-red">
                {problem}
              </p>
            )}
            {changes.length > 0 && (
              <div role="alert" className="mb-4">
                <p className="font-semibold">
                  The order changed while this waited.
                </p>
                <ul className="mt-1 list-disc pl-5">
                  {changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <p className="mt-1">
                  It&rsquo;s being asked again with the new facts.
                </p>
              </div>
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
                      className={field}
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
              <div className="flex flex-wrap items-center gap-3">
                {proposal && shown && (
                  <Button
                    kind="primary"
                    data-key="approve"
                    busy={off}
                    onClick={approve}
                    aria-describedby={`${ids}-hint`}
                    onKeyDown={(e) => {
                      if (e.ctrlKey || e.metaKey) return;
                      if (e.key === "Enter" || e.key === " ") {
                        e.preventDefault();
                        setStray(true);
                      }
                    }}
                    onKeyUp={(e) => e.key === " " && e.preventDefault()}
                  >
                    {approveLabel(shown)}
                  </Button>
                )}
                {proposal &&
                  (mode === "change" ? (
                    <Button kind="quiet" onClick={() => setMode("look")}>
                      Cancel
                    </Button>
                  ) : (
                    <Button data-key="change" onClick={() => setMode("change")}>
                      Change
                    </Button>
                  ))}
                {!onlyTakeOver && (
                  <Button
                    kind={proposal ? "secondary" : "primary"}
                    data-key="decline"
                    onClick={() => setMode("decline")}
                  >
                    {proposal ? "Decline" : "Answer"}
                  </Button>
                )}
                <Button
                  kind={onlyTakeOver ? "primary" : "quiet"}
                  className={onlyTakeOver ? "" : "sm:ml-auto"}
                  busy={off}
                  onClick={takeOver}
                >
                  Take over
                </Button>
              </div>
            )}
            {proposal && (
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

/**
 * Under a text field once it holds all it can: a longer paste is cut without a
 * word, and a reply goes to a customer.
 */
function Full({ text, most }: { text: string; most: number }) {
  return (
    <output className="mt-1 block text-red empty:mt-0">
      {text.length >= most &&
        `That's the most this holds: ${most.toLocaleString("en-US")} characters. Check that the end is there.`}
    </output>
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
