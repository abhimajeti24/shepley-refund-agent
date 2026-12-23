"use client";

import {
  type MouseEvent,
  type ReactNode,
  useState,
  useSyncExternalStore,
} from "react";
import { flushSync } from "react-dom";
import { Button, buttonLook } from "@/components/button";
import { product } from "@/lib/product";
// Its type only: the data comes in as a prop, so no script carries it.
import type { Demo as Recorded, Told, ToldRow } from "@/site/demo";

/** `sure`: the decline shows its fixed reason and waits. */
type At = "asked" | "sure" | "approved" | "saved" | "not_saved" | "declined";

const inset = "px-4 py-5 sm:px-6";
const columns = "md:grid-cols-[minmax(0,1fr)_minmax(0,1.15fr)]";
const link =
  "inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline";
const heading = "font-semibold text-balance focus:outline-none";

const longDay = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(iso));
/** The app's button names the amount. Here the recorded question holds it. */
const amountIn = (question = "") => question.match(/\$[\d,.]+/)?.[0];

/** Sections 1 and 2. One state for both, so they can never disagree. */
export function Demo({ demo }: { demo: Recorded }) {
  const { first, approved, offer, declined, next } = demo;
  const [at, setAt] = useState<At>("asked");
  // What the last press decided, for people who cannot see it change.
  const [said, setSaid] = useState("");
  // Until scripts run nothing can answer a press, so the buttons are off.
  const off = useSyncExternalStore(
    () => () => {},
    () => false,
    () => true,
  );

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
  const undecided = asking || at === "approved";
  const uses = next.saved.rows.findIndex((r) => r.used);
  return (
    <>
      <output className="sr-only">{said}</output>
      <section aria-labelledby="asks-once">
        <div className={`grid gap-y-3 md:items-end ${columns}`}>
          <h1
            id="asks-once"
            className="scroll-mt-6 text-4xl font-semibold tracking-tight lg:text-6xl"
          >
            {product.tagline}
          </h1>
          <p className="text-slate md:pl-6 lg:text-lg">
            {product.name} works refund and return tickets for online shops.
            When your policy runs out, it asks you, then remembers.
          </p>
        </div>
        <Case
          told={first}
          rows={first.rows}
          side={asking ? "on-fill bg-canary" : ""}
        >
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
                    <Button disabled={off} onClick={press("sure", "why-not")}>
                      Decline
                    </Button>
                  </div>
                  <p className="mt-3">You run support here. Your call.</p>
                  <noscript>
                    <p className="mt-3">
                      These buttons need scripts, and scripts are off here.
                    </p>
                  </noscript>
                </>
              ) : (
                <>
                  <h3 id="why-not" tabIndex={-1} className={`mt-6 ${heading}`}>
                    Why not?
                  </h3>
                  <p className="mt-1">&ldquo;{declined.reason}&rdquo;</p>
                  <p className="mt-1 text-sm">
                    This page has one reason to give, because the recording
                    answers that one.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-3">
                    <Button onClick={press("declined", "outcome", "Declined.")}>
                      Decline
                    </Button>
                    <Button kind="quiet" onClick={press("asked", "question")}>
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
                <div data-part className="scroll-my-4 border-t border-line">
                  <div className={`[view-transition-name:answer] ${inset}`}>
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
                    <Button onClick={press("not_saved", "next", "Not saved.")}>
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
        </Case>
        <p className="mt-3 text-sm text-slate">
          Replayed from a real run on {longDay(demo.recordedOn)}. The shop is
          made up.
        </p>
      </section>

      <section aria-labelledby="next" className="mt-20 lg:mt-28">
        <h2
          id="next"
          tabIndex={-1}
          className={`scroll-mt-6 text-3xl tracking-tight ${heading}`}
        >
          {at === "saved"
            ? "The next case closed by itself"
            : at === "not_saved" || at === "declined"
              ? "The next case asks again"
              : "The next case"}
        </h2>
        {at === "saved" ? (
          <Case told={next.saved} rows={next.saved.rows.slice(0, uses)}>
            <div
              className={`bg-pink text-on-fill [view-transition-name:answer] ${inset}`}
            >
              <p className="font-semibold">{next.saved.rows[uses]?.text}</p>
              <p className="mt-1 text-xl">
                &ldquo;{next.saved.rows[uses]?.quote}&rdquo;
              </p>
              <p className="mt-1">Saved by you</p>
            </div>
            <div className={inset}>
              {next.saved.rows.slice(uses + 1).map((r) => (
                <p key={r.text} className="text-xl font-semibold">
                  {r.text}
                </p>
              ))}
              <Sent to={next.saved.customer} reply={next.saved.reply} />
            </div>
          </Case>
        ) : at === "not_saved" || at === "declined" ? (
          <Case told={next.unsaved} rows={next.unsaved.rows}>
            <div className={inset}>
              <p className="text-xl font-semibold">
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
                {at === "declined" ? "Go back and approve" : "Go back and save"}
              </Button>
            </div>
            <div className={`border-t border-line ${inset}`}>
              <Question ask={next.unsaved.ask} />
            </div>
          </Case>
        ) : (
          <Case told={next.unsaved}>
            <div className={inset}>
              <p className="text-xl font-semibold text-balance">
                Same question. What happens here depends on your answer.
              </p>
              <a
                href={at === "approved" ? "#offer" : "#asks-once"}
                className={`mt-2 ${link}`}
              >
                Go up to the question
              </a>
            </div>
          </Case>
        )}
        <p className="mt-3 text-sm text-slate">
          This {undecided ? "ticket" : "case"} is replayed from a real run too.
        </p>
      </section>
    </>
  );
}

/**
 * The ticket and what was done about it, with whoever has the say beside them.
 * On a phone that comes second, so the question is near the top.
 */
function Case({
  told,
  rows,
  side = "",
  children,
}: {
  told: Told;
  rows?: ToldRow[];
  side?: string;
  children: ReactNode;
}) {
  return (
    <div
      className={`-mx-4 mt-6 grid border-y border-line bg-paper sm:mx-0 sm:mt-8 sm:overflow-clip sm:rounded-sm sm:border-x md:grid-rows-[auto_1fr] ${columns}`}
    >
      <div className={inset}>
        <p className="font-semibold">New ticket, from {told.customer}</p>
        <blockquote className="mt-2">&ldquo;{told.message}&rdquo;</blockquote>
      </div>
      <div
        data-part
        className={`scroll-my-4 border-y border-line md:col-start-2 md:row-span-2 md:row-start-1 md:border-y-0 md:border-l ${side}`}
      >
        {children}
      </div>
      {rows && (
        <div className={`md:pt-0 ${inset}`}>
          <p className="font-semibold">What Shepley did</p>
          <Rows rows={rows} />
          <details className="mt-1 text-sm">
            <summary className={`cursor-pointer ${link}`}>
              Read what its agents found
            </summary>
            <p className="mt-1 text-slate">
              The agents&rsquo; own words, as recorded. One line is left out: it
              only names an internal id of the order.
            </p>
            {rows.map(
              (r) =>
                r.details && (
                  <div key={r.text} className="mt-3 space-y-1">
                    <p className="font-semibold">{r.text}</p>
                    {r.details.map((d) => (
                      <p key={d}>{d}</p>
                    ))}
                  </div>
                ),
            )}
          </details>
        </div>
      )}
    </div>
  );
}

const Rows = ({ rows }: { rows: ToldRow[] }) => (
  <ol className="mt-2 divide-y divide-line text-sm tabular-nums">
    {rows.map((r) => (
      <li key={r.text} className="py-1">
        {r.text}
      </li>
    ))}
  </ol>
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

const Sent = ({ to, reply }: { to: string; reply: string | null }) => (
  <>
    <p className="mt-3 text-sm text-slate">Sent to {to}</p>
    <blockquote className="mt-1">&ldquo;{reply}&rdquo;</blockquote>
  </>
);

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
