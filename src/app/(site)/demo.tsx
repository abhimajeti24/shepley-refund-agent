"use client";

import { type MouseEvent, useState } from "react";
import { flushSync } from "react-dom";
import { Button, buttonLook } from "@/components/button";
import { Moss } from "@/components/moss";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { product } from "@/lib/product";
// Its type only: the data comes in as a prop, so no script carries it.
import type { Demo as Recorded, Told, ToldRow } from "@/site/demo";
import { Findings, inset, link, longDay, Rows, Sent } from "./told";

/** `sure`: the decline shows its fixed reason and waits. */
type At = "asked" | "sure" | "approved" | "saved" | "not_saved" | "declined";

const heading = "font-semibold text-balance focus:outline-none";
const card = "overflow-clip rounded-md border bg-paper";
const statement =
  "text-2xl font-semibold tracking-tight text-balance lg:text-4xl";

/** The app's button names the amount. Here the recorded question holds it. */
const amountIn = (question = "") => question.match(/\$[\d,.]+/)?.[0];

/** Sections 1 and 2. One state for both, so they can never disagree. */
export function Demo({ demo }: { demo: Recorded }) {
  const { first, approved, offer, declined, next } = demo;
  const [at, setAt] = useState<At>("asked");
  // What the last press decided, for people who cannot see it change.
  const [said, setSaid] = useState("");
  // Until scripts run nothing can answer a press, so the buttons are off.
  const off = useBeforeScripts();

  /** Changes the one state, then takes the visitor to the heading of what changed. */
  const press =
    (to: At, id: string, says = "") =>
    (e: MouseEvent) => {
      // The rest of a double click can land on a button that has just appeared.
      if (e.detail > 1) return;
      const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
      const carry =
        to === "saved" && !calm && "startViewTransition" in document;
      const show = () => {
        flushSync(() => {
          setAt(to);
          setSaid(says);
        });
        const changed = document.getElementById(id);
        changed?.focus({ preventScroll: true });
        // Its buttons too: on a phone they are further down than the heading.
        const part = changed?.closest("[data-part]");
        (part ?? changed)?.scrollIntoView({
          block: part ? "nearest" : "start",
          behavior: calm || carry ? "instant" : "smooth",
        });
      };
      if (!carry) return show();
      // It is refused in a hidden tab, for one. The change is made all the same.
      document.startViewTransition(show).ready.catch(() => {});
    };

  const asking = at === "asked" || at === "sure";
  const settled = !asking && at !== "declined";
  const undecided = asking || at === "approved";
  const uses = next.saved.rows.findIndex((r) => r.used);
  return (
    <>
      <output className="sr-only">{said}</output>
      {/* All of the first screen asks, and once someone has decided it stops. */}
      <section
        aria-labelledby="asks-once"
        className={`wide overflow-clip border-b transition-colors duration-500 ${asking ? "on-fill border-canary bg-canary" : "border-line"}`}
      >
        <div className="grid gap-x-12 lg:min-h-[min(100svh-4.1rem,56rem)] lg:grid-cols-2 lg:grid-rows-[auto_1fr] xl:gap-x-16">
          <h1
            id="asks-once"
            className="scroll-mt-6 pt-8 text-[clamp(3rem,16.5vw,6rem)] leading-none font-semibold tracking-[-0.035em] whitespace-nowrap lg:pt-14 lg:text-[min(8.2vw,6rem)]"
          >
            {product.tagline}
          </h1>
          <div className="flex items-end justify-between gap-x-4 lg:flex-col lg:items-start">
            <p className="max-w-md pt-3 pb-6 text-pretty sm:text-xl lg:pt-5 lg:pb-0">
              {product.name} works refund and return tickets for online shops.
              When your policy runs out, it asks you, then remembers.
            </p>
            {/* He sits on the card on a phone, and elsewhere on the edge of the
                screen for as long as there is more of this section below. */}
            <div className="grid w-32 shrink-0 *:[grid-area:1/1] sm:w-44 lg:sticky lg:bottom-0 lg:w-[min(30rem,56svh)]">
              <div className={asking ? "sits-up" : "invisible"}>
                <Moss pose="asking" size={480} />
              </div>
              {/* Their pictures come once scripts run, so they are there in time.
                  After a no he works on: it is nothing to smile about. */}
              {!off && (
                <>
                  <div className={settled ? "sits-up" : "invisible"}>
                    <Moss pose="done" size={480} />
                  </div>
                  <div className={at === "declined" ? "sits-up" : "invisible"}>
                    <Moss pose="working" size={480} />
                  </div>
                </>
              )}
            </div>
          </div>
          <div className="relative pb-8 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:self-center lg:py-10">
            <div
              className={`${card} ${asking ? "border-paper" : "border-line"}`}
            >
              <div className={inset}>
                <Ticket told={first} />
              </div>
              <div data-part className="scroll-my-4 border-t border-line">
                {asking ? (
                  <div className={inset}>
                    <Question id="question" ask={first.ask} />
                    {at === "asked" ? (
                      <>
                        <div className="mt-6 flex flex-wrap gap-3">
                          <Button
                            kind="primary"
                            disabled={off}
                            onClick={press("approved", "outcome", "Approved.")}
                          >
                            Approve refund of {amountIn(first.ask?.question)}
                          </Button>
                          <Button
                            disabled={off}
                            onClick={press("sure", "why-not")}
                          >
                            Decline
                          </Button>
                        </div>
                        <p className="mt-3">You run support here. Your call.</p>
                        <noscript>
                          <p className="mt-3">
                            These buttons need scripts, and scripts are off
                            here.
                          </p>
                        </noscript>
                      </>
                    ) : (
                      <>
                        <h3
                          id="why-not"
                          tabIndex={-1}
                          className={`mt-6 ${heading}`}
                        >
                          Why not?
                        </h3>
                        <p className="mt-1">&ldquo;{declined.reason}&rdquo;</p>
                        <p className="mt-1 text-sm">
                          This page has one reason to give, because the
                          recording answers that one.
                        </p>
                        <div className="mt-4 flex flex-wrap gap-3">
                          <Button
                            onClick={press("declined", "outcome", "Declined.")}
                          >
                            Decline
                          </Button>
                          <Button
                            kind="quiet"
                            onClick={press("asked", "question")}
                          >
                            Cancel
                          </Button>
                        </div>
                      </>
                    )}
                  </div>
                ) : at === "declined" ? (
                  <div className={inset}>
                    <Outcome
                      title="A reply went out instead"
                      rows={declined.rows}
                      to={first.customer}
                      reply={declined.reply}
                    />
                    <p className="mt-3 text-sm text-slate">
                      What came after the no is replayed too, from a real run on{" "}
                      {longDay(declined.recordedOn)}.
                    </p>
                    <a
                      href="#next"
                      className={`mt-5 inline-flex items-center ${buttonLook("primary")}`}
                    >
                      See the next case
                    </a>
                  </div>
                ) : (
                  <>
                    <div className={inset}>
                      <Outcome
                        title="The refund went out"
                        rows={approved.rows}
                        to={first.customer}
                        reply={approved.reply}
                      />
                    </div>
                    {at === "approved" ? (
                      <div
                        data-part
                        className="scroll-my-4 border-t border-line"
                      >
                        <div
                          className={`[view-transition-name:answer] ${inset}`}
                        >
                          <h3
                            id="offer"
                            tabIndex={-1}
                            className={`scroll-mt-6 ${heading}`}
                          >
                            Use this answer next time?
                          </h3>
                          <Ruling offer={offer} />
                        </div>
                        <div className="flex flex-wrap gap-3 px-4 pb-5 sm:px-6">
                          <Button
                            kind="primary"
                            onClick={press(
                              "saved",
                              "next",
                              "Saved. Shepley will use it from now on.",
                            )}
                          >
                            Save this answer
                          </Button>
                          <Button
                            onClick={press("not_saved", "next", "Not saved.")}
                          >
                            Not this time
                          </Button>
                        </div>
                      </div>
                    ) : at === "saved" ? (
                      <div className={`bg-pink text-on-fill ${inset}`}>
                        <p className="font-semibold">Saved by you</p>
                        <Ruling offer={offer} />
                      </div>
                    ) : (
                      <p className={`border-t border-line ${inset}`}>
                        This answer was not saved.
                      </p>
                    )}
                  </>
                )}
              </div>
              <div className="border-t border-line px-4 py-2 sm:px-6">
                <Steps rows={first.rows} />
              </div>
            </div>
            <p className={`mt-3 text-sm ${asking ? "" : "text-slate"}`}>
              Replayed from a real run on {longDay(demo.recordedOn)}. The shop
              is made up.
            </p>
          </div>
        </div>
      </section>

      {/* Pink from edge to edge when it closed on the answer just saved. What is
          slate elsewhere is as dark as the rest on it, to be readable. */}
      <section
        aria-labelledby="next"
        className={`wide py-16 transition-colors duration-500 lg:py-28 ${at === "saved" ? "on-fill bg-pink [--color-slate:var(--color-on-fill)]" : "bg-paper"}`}
      >
        <h2
          id="next"
          tabIndex={-1}
          className={`scroll-mt-6 text-4xl tracking-tight lg:text-6xl ${heading}`}
        >
          {at === "saved"
            ? "The next case closed by itself"
            : at === "not_saved" || at === "declined"
              ? "The next case asks again"
              : "The next case"}
        </h2>
        <div className="mt-8 grid gap-x-16 gap-y-8 lg:mt-12 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-rows-[auto_1fr]">
          <div className="lg:text-lg">
            <Ticket told={next.saved} />
          </div>
          <div
            data-part
            className="scroll-my-4 lg:col-start-2 lg:row-span-2 lg:row-start-1"
          >
            {at === "saved" ? (
              <>
                <div className="bg-pink text-on-fill [view-transition-name:answer]">
                  <p className="font-semibold">{next.saved.rows[uses]?.text}</p>
                  <p className="mt-2 text-4xl font-semibold tracking-tight text-balance lg:text-6xl">
                    &ldquo;{next.saved.rows[uses]?.quote}&rdquo;
                  </p>
                  <p className="mt-3">Saved by you</p>
                </div>
                <div className={`mt-8 border-paper ${card} ${inset}`}>
                  {next.saved.rows.slice(uses + 1).map((r, i) => (
                    // A recording never reorders, and can say the same twice.
                    // biome-ignore lint/suspicious/noArrayIndexKey: see above
                    <p key={i} className="text-xl font-semibold">
                      {r.text}
                    </p>
                  ))}
                  <Sent to={next.saved.customer} reply={next.saved.reply} />
                </div>
              </>
            ) : at === "not_saved" || at === "declined" ? (
              <>
                <p className={statement}>
                  {at === "declined"
                    ? "A no isn’t saved, so it asks."
                    : "Nothing was saved, so it asks."}
                </p>
                <Button
                  kind="primary"
                  className="mt-4"
                  onClick={
                    at === "declined"
                      ? press("asked", "question")
                      : press("approved", "offer")
                  }
                >
                  {at === "declined"
                    ? "Go back and approve"
                    : "Go back and save"}
                </Button>
                <div className={`mt-8 border-line ${card} ${inset}`}>
                  <Question ask={next.unsaved.ask} />
                </div>
              </>
            ) : (
              <>
                <p className={statement}>
                  Same question. What happens here depends on your answer.
                </p>
                <a
                  href={at === "approved" ? "#offer" : "#asks-once"}
                  className={`mt-2 ${link}`}
                >
                  Go up to the question
                </a>
              </>
            )}
          </div>
          {!undecided && (
            <div>
              {at === "saved" ? (
                // The rest of its rows stand beside them, so these are not all.
                <Steps
                  rows={next.saved.rows.slice(0, uses)}
                  did="What came before"
                />
              ) : (
                <Steps rows={next.unsaved.rows} />
              )}
            </div>
          )}
        </div>
        <p className="mt-8 text-sm text-slate">
          This {undecided ? "ticket" : "case"} is replayed from a real run too.
        </p>
      </section>
    </>
  );
}

const Ticket = ({ told }: { told: Told }) => (
  <>
    <p className="font-semibold">New ticket, from {told.customer}</p>
    <blockquote className="mt-2">&ldquo;{told.message}&rdquo;</blockquote>
  </>
);

/** Closed at first. On a phone it comes last, so the question is near the top. */
const Steps = ({
  rows,
  did = "What Shepley did",
}: {
  rows: ToldRow[];
  did?: string;
}) => (
  <details>
    <summary className={`cursor-pointer ${link}`}>
      {did}, in {rows.length} steps
    </summary>
    <Rows rows={rows} />
    <Findings
      rows={rows}
      left=" One line is left out: it only names an internal id of the order."
    />
  </details>
);

const Question = ({ id, ask }: { id?: string; ask: Told["ask"] }) => {
  const H = id ? "h2" : "h3";
  return (
    <>
      <H
        id={id}
        tabIndex={-1}
        className={`${id ? "text-2xl tracking-tight sm:text-3xl" : "text-xl"} ${heading}`}
      >
        {ask?.question}
      </H>
      {ask?.why.map((w) => (
        <p key={w} className={id ? "mt-3 sm:text-lg" : "mt-2"}>
          {w}
        </p>
      ))}
      <ul className="mt-3 grid gap-1 text-sm tabular-nums">
        {ask?.found.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
    </>
  );
};

function Outcome({
  title,
  rows,
  to,
  reply,
}: {
  title: string;
  rows: ToldRow[];
  to: string;
  reply: string;
}) {
  return (
    <>
      <h2
        id="outcome"
        tabIndex={-1}
        className={`text-2xl tracking-tight ${heading}`}
      >
        {title}
      </h2>
      <Rows rows={rows} />
      <Sent to={to} reply={reply} />
    </>
  );
}

/** An answer in the app's words: what it is about, what it says, when it holds. */
const Ruling = ({ offer }: { offer: Recorded["offer"] }) => (
  <>
    <p className="mt-2">{offer.question}</p>
    <p className="mt-2 text-xl">&ldquo;{offer.ruling}&rdquo;</p>
    <p className="mt-2 text-sm">
      {offer.does} {offer.when}.
    </p>
  </>
);
