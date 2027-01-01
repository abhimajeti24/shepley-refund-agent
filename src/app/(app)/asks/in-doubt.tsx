"use client";

import Link from "next/link";
import { useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { Arrival } from "@/api/arrival";
import type { Choice } from "@/asks/asks";
import { Button } from "@/components/button";
import { didWhat, shownNow } from "@/lib/format";
import type { Currency } from "@/shop/store";
import { ifLost, noReply } from "../answers/buttons";
import { decideAction } from "./actions";
import { DraftReply, inWords, type Shown } from "./ask-detail";
import { useDesk } from "./keys";

type Word = "went_out" | "take_over";

/**
 * The two answers to what nobody can tell: whether something went out. Neither
 * sends anything, and neither can be taken back, so both weigh the same and no
 * key of the desk presses one.
 */
export function WentOut({
  askId,
  caseId,
  next,
  proposal,
  heading,
  cardLast4,
  currency,
  arrived,
  level,
  closed,
  inShopify,
  owing,
}: {
  askId: string;
  caseId: string;
  next: string | null;
  proposal: Shown;
  heading: string;
  cardLast4: string | null;
  currency: Currency;
  arrived: Arrival;
  level: 2 | 3;
  /** Why nobody can answer here, if so. */
  closed: string | null;
  /** Whether Shopify was found to show it, so that only one answer is left. */
  inShopify: boolean;
  /** Whether the order is cancelled, and the customer may not have all the money. */
  owing: boolean;
}) {
  const desk = useDesk();
  const ids = useId();
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [found, setFound] = useState("");
  const told = useRef<HTMLParagraphElement>(null);
  const H = level === 2 ? "h2" : "h3";
  const shown = found || (inShopify ? shownNow(proposal.action) : "");

  async function say(choice: Word) {
    if (busy || !desk.online) return;
    setBusy(true);
    setProblem("");
    const c: Choice = { choice };
    const r = await decideAction(askId, c).catch(ifLost(null));
    setBusy(false);
    if (r === null) return setProblem(noReply);
    if (r === "forbidden") return setProblem("Only approvers can answer.");
    if (r === "not_found")
      return setProblem("This ask is gone. Someone may have answered it.");
    if (r.ok) return desk.decided(done(choice), next);
    if (r.why === "answered")
      return setProblem(
        `${r.by} was first and ${didWhat(r.choice, true, false, true)}.`,
      );
    if (r.why === "refused") return setProblem(r.problem);
    if (r.why !== "shown") return;
    // The button that was pressed goes, so the focus gets what is said instead.
    flushSync(() => setFound(r.problem));
    told.current?.focus();
  }

  const done = (choice: Word) => (
    <>
      {choice === "went_out"
        ? arrived === "typed"
          ? "Closed. Copy the reply there. "
          : "Closed. "
        : "It's yours now. Look at the order in Shopify first. "}
      <Link
        href={`/cases/${caseId}`}
        prefetch={false}
        className="text-carbon underline underline-offset-4 hover:no-underline"
      >
        Open the case
      </Link>
    </>
  );
  const button = (choice: Word, words: string) => (
    <Button
      busy={busy || !desk.online}
      aria-describedby={`${ids}-${choice}`}
      // Not the end of a double press, nor a key that is still held down.
      onClick={(e) => {
        if (e.detail <= 1) say(choice);
      }}
      onKeyDown={(e) => e.repeat && e.preventDefault()}
    >
      {words}
    </Button>
  );

  return (
    <>
      <section className="border-t border-line px-4 py-5 sm:px-6">
        <H className="font-semibold">{heading}</H>
        <div className="mt-2">
          <p className="tabular-nums">
            {inWords(proposal, cardLast4, currency)}
          </p>
          <DraftReply text={proposal.reply} />
        </div>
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
            {shown && (
              <p
                ref={told}
                tabIndex={-1}
                className="mb-4 font-semibold focus:outline-none"
              >
                {shown}
              </p>
            )}
            <div className="mb-4 grid max-w-prose gap-2">
              <p id={`${ids}-went_out`}>
                &ldquo;It went out&rdquo; closes the case and releases the reply
                {owing && !shown
                  ? ", which can say that all of the money goes back. If some of it is still missing in Shopify, give it back there first."
                  : "."}
              </p>
              {!shown && (
                <p id={`${ids}-take_over`}>
                  &ldquo;It didn&rsquo;t&rdquo; makes the case yours. Shepley
                  sends nothing more for it. Look in Shopify first, and do there
                  what is still to do.
                </p>
              )}
            </div>
            <div className="flex flex-wrap gap-3">
              {button("went_out", "It went out")}
              {!shown && button("take_over", "It didn\u2019t")}
            </div>
          </>
        )}
      </div>
    </>
  );
}
