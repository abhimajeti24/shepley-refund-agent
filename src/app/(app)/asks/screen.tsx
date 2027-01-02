import Link from "next/link";
import type { ReactNode } from "react";
import type { AskDetail, OpenAsk } from "@/asks/queries";
import { askWords, headingOf } from "@/asks/words";
import type { Member } from "@/auth/guard";
import { nameOf } from "@/auth/names";
import { hasRole } from "@/auth/roles";
import { Moss } from "@/components/moss";
import { didWhat } from "@/lib/format";
import type { After } from "@/memory/save";
import { NewTicketLink } from "../cases/new/new-ticket";
import { Decide, RunSample, type Shown } from "./ask-detail";
import { WentOut } from "./in-doubt";
import { Heading, LastChecked } from "./keys";

const link = "text-carbon underline underline-offset-4 hover:no-underline";

/** How long something has waited, short enough for a list row. */
export function waited(from: Date, now = Date.now()) {
  const min = Math.floor((now - from.getTime()) / 60_000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  return hours < 24 ? `${hours} h` : `${Math.floor(hours / 24)} d`;
}
const ago = (from: Date) => {
  const w = waited(from);
  return w === "just now" ? w : `${w} ago`;
};

/** The list beside the ask. On a phone it stands alone at /asks. */
export function AskList({
  asks,
  current,
  level,
  samples,
}: {
  asks: OpenAsk[];
  current?: string;
  level: 1 | 2;
  /** Whether this person can run a sample case here. */
  samples: boolean;
}) {
  const H = level === 1 ? "h1" : "h2";
  return (
    <>
      <nav aria-label="Asks" className="sheet">
        <H className="flex items-baseline justify-between px-4 py-3 text-xl font-semibold">
          Asks
          <span className="text-base font-normal text-slate tabular-nums">
            {asks.length} waiting
          </span>
        </H>
        <ul className="divide-y divide-line border-t border-line">
          {asks.map((a, i) => (
            <li key={a.id}>
              <Link
                href={`/asks/${a.id}`}
                prefetch={false}
                data-ask-link
                data-open={current === undefined && i === 0 ? "" : undefined}
                aria-current={a.id === current ? "page" : undefined}
                className="block px-4 py-3 transition-colors hover:bg-sheet focus-visible:-outline-offset-2 aria-[current]:bg-rail md:data-open:bg-rail"
              >
                <span className="line-clamp-2 font-semibold">{a.question}</span>
                <span className="mt-0.5 flex justify-between gap-x-3 text-sm text-slate">
                  <span className="truncate">{a.customer}</span>
                  <span className="shrink-0 tabular-nums">
                    {waited(a.createdAt)}
                  </span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
        {asks.length === 0 && (
          <p className="px-4 py-3 text-slate">Nothing else needs you.</p>
        )}
      </nav>
      {asks.length > 0 && (
        <p className="mt-3 px-4 text-sm text-slate">
          <LastChecked />
        </p>
      )}
      {samples && <RunSample />}
    </>
  );
}

/** One ask: the question, why it stopped, what it found, what it would do. */
export async function AskView({
  detail,
  member,
  level,
  next,
  after = null,
  stale = null,
}: {
  detail: AskDetail;
  member: Member;
  level: 1 | 2;
  next: string | null;
  /** What this person finds on it once it is approved, if anything. */
  after?: After | null;
  /** Why the order shown may not be as it is in Shopify now, if so. */
  stale?: string | null;
}) {
  const { ask, proposal, decision, order, open, changes } = detail;
  const H = level === 1 ? "h2" : "h3";
  const inDoubt = ask.rule === "in_doubt";
  const said = detail.saidDone || inDoubt;
  const closed = decision
    ? `${await nameOf(decision.userId, member)} ${didWhat(decision.choice, proposal !== null, detail.saidDone, inDoubt)}${said ? "," : " this"} ${ago(decision.createdAt)}.`
    : detail.newer
      ? "This question was put again, with newer facts."
      : detail.state !== "waiting"
        ? `This case is ${detail.state.replace("_", " ")} now.`
        : hasRole(member.role, "approver")
          ? null
          : "Only approvers can answer.";
  const words = askWords(detail);
  // What stands above the button is not said twice.
  const once = (line: string) => closed || !order?.elsewhere.includes(line);
  const [why, found] = [words.why.filter(once), words.found.filter(once)];
  const shown: Shown | null = proposal && {
    action: proposal.action,
    orderNumber: proposal.orderNumber,
    lines: proposal.lines,
    amountCents: proposal.amountCents,
    clauses: proposal.clauses,
    reply: proposal.reply,
    hash: proposal.hash,
  };
  const message = (
    <blockquote className="mt-2 rounded-sm bg-sheet px-4 py-3">
      <p className="font-semibold">{detail.subject}</p>
      <p className="mt-1 whitespace-pre-line">{detail.message}</p>
    </blockquote>
  );

  return (
    <article className="sheet">
      <header className="px-4 py-5 sm:px-6">
        <Heading key={ask.id} level={level}>
          {ask.question}
        </Heading>
        <p className="mt-1 text-slate">
          {detail.customer}
          {order && (
            <>
              {" · "}
              <Link
                href={`/shop/${order.number}`}
                prefetch={false}
                className={link}
              >
                order {order.number}
              </Link>
            </>
          )}
          {" · "}
          {open
            ? `waiting ${waited(ask.createdAt)}`
            : `asked ${ago(ask.createdAt)}`}
        </p>
        {detail.newer && (
          <Link
            href={`/asks/${detail.newer}`}
            prefetch={false}
            className={`mt-2 inline-flex min-h-11 items-center ${link}`}
          >
            Open the newer question
          </Link>
        )}
      </header>

      {/* There from the start, so that what comes into it later is read out. */}
      {changes && (
        <div aria-live="polite">
          {stale && <p className="px-4 pb-5 sm:px-6">{stale}</p>}
          {changes.length > 0 && (
            <div className="px-4 pb-5 sm:px-6">
              <p className="font-semibold">
                The order changed since this was asked:
              </p>
              <ul className="mt-1 list-disc pl-5 tabular-nums">
                {changes.map((c) => (
                  <li key={c}>{c}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      <section
        className={`mx-4 mb-5 rounded-sm px-4 py-3 sm:mx-6 ${open ? "bg-canary text-on-fill" : "border border-line"}`}
      >
        <H className="font-semibold">Why I stopped</H>
        {why.map((w) => (
          <p key={w} className="mt-1">
            {w}
          </p>
        ))}
      </section>

      <section className="border-t border-line px-4 py-5 sm:px-6">
        {found.length > 0 ? (
          <div className="xl:grid xl:grid-cols-2 xl:gap-x-8">
            <div>
              <H className="font-semibold">What I found</H>
              <ul className="mt-2 grid gap-2 wrap-anywhere tabular-nums">
                {found.map((f) => (
                  <Fact key={f}>{f}</Fact>
                ))}
              </ul>
            </div>
            {/* There to be read beside the facts, unless it is long. */}
            <details
              className="group mt-3 xl:-mt-2.5"
              open={detail.message.length < 400}
            >
              <summary className="flex min-h-11 cursor-pointer items-center gap-x-3 font-semibold">
                Their message
                <span className="font-normal text-carbon underline underline-offset-4 group-open:hidden">
                  Read it
                </span>
              </summary>
              {message}
            </details>
          </div>
        ) : (
          <>
            <H className="font-semibold">Their message</H>
            {message}
          </>
        )}
      </section>

      {inDoubt && shown ? (
        <WentOut
          key={ask.id}
          askId={ask.id}
          caseId={ask.caseId}
          next={next}
          proposal={shown}
          heading={headingOf(detail)}
          cardLast4={order ? order.cardLast4 : null}
          currency={detail.currency}
          arrived={detail.arrived}
          level={level === 1 ? 2 : 3}
          closed={closed}
          inShopify={detail.shown}
          owing={detail.owing}
        />
      ) : (
        <Decide
          key={ask.id}
          askId={ask.id}
          caseId={ask.caseId}
          next={next}
          proposal={shown}
          heading={headingOf(detail)}
          byHand={detail.byHand}
          inStore={detail.inStore}
          order={order?.customer.id === detail.customerId ? order : null}
          before={detail.before}
          beside={detail.beside}
          wouldDo={ask.wouldDo}
          cited={words.cited}
          cardLast4={order ? order.cardLast4 : "on file"}
          level={level === 1 ? 2 : 3}
          closed={closed}
          onlyAPerson={detail.onlyAPerson}
          orders={detail.orders}
          noOrder={detail.noOrder}
          currency={detail.currency}
          arrived={detail.arrived}
          after={after}
        />
      )}
    </article>
  );
}

const Fact = ({ children }: { children: ReactNode }) => <li>{children}</li>;

/** No asks waiting: the first run, or a quiet desk. */
export function Nothing({
  ever,
  approver,
  samples,
  newTicket,
}: {
  ever: boolean;
  approver: boolean;
  /** Whether this workspace has a sample shop. One of a store has none. */
  samples: boolean;
  /** Whether this person can type in a ticket here. */
  newTicket: boolean;
}) {
  return (
    <>
      <Heading level={1}>Asks</Heading>
      <div className="group mt-6 px-4 py-6 sm:flex sm:items-center sm:justify-between sm:gap-x-10 sm:px-6 sheet">
        <div>
          {ever ? (
            <>
              <p className="text-lg font-semibold">Nothing needs you.</p>
              <p className="mt-1 text-slate">
                <LastChecked />
              </p>
              {approver && samples && <RunSample />}
            </>
          ) : (
            <>
              <p className="text-lg font-semibold">No asks yet.</p>
              <p className="mt-1 max-w-prose text-slate">
                When a case needs a person, it waits here.
                {samples &&
                  " The sample case shows how: a torn tent that came late, and a policy that doesn't say how that counts."}
              </p>
              {samples &&
                (approver ? (
                  <RunSample primary />
                ) : (
                  <p className="mt-4">An approver can run a sample case.</p>
                ))}
            </>
          )}
          {newTicket && <NewTicketLink className="mt-4" />}
        </div>
        {/* The picture has an empty edge. Moss stays out of errors. */}
        <div className="-mb-6 -ml-9 shrink-0 group-has-[[data-problem]]:invisible sm:m-0">
          <Moss pose="resting" size={176} />
        </div>
      </div>
    </>
  );
}

/** The list and the ask side by side, or one at a time on a phone. */
export function Panes({
  list,
  ask,
  phone,
}: {
  list: ReactNode;
  ask: ReactNode;
  phone: "list" | "ask";
}) {
  return (
    <div className="grid gap-6 md:grid-cols-[minmax(0,15rem)_minmax(0,1fr)] xl:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] md:items-start">
      <div className={phone === "list" ? "" : "hidden md:block"}>{list}</div>
      <div className={phone === "ask" ? "" : "hidden md:block"}>{ask}</div>
    </div>
  );
}
