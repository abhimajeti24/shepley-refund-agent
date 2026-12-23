import { eq } from "drizzle-orm";
import Link from "next/link";
import type { ReactNode } from "react";
import type { AskDetail, OpenAsk } from "@/asks/queries";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { user } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { day, daysLate, verbs } from "@/lib/format";
import { dropData } from "@/lib/log";
import type { Offer } from "@/memory/save";
import { clauseText } from "@/shop/policy";
import { Decide, RunSample, type Shown } from "./ask-detail";
import { Heading, LastChecked } from "./keys";

export const sheet =
  "-mx-4 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x";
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
  approver,
}: {
  asks: OpenAsk[];
  current?: string;
  level: 1 | 2;
  approver: boolean;
}) {
  const H = level === 1 ? "h1" : "h2";
  return (
    <>
      <nav aria-label="Asks" className={sheet}>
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
                className="block px-4 py-3 transition-colors hover:bg-sheet focus-visible:-outline-offset-2 aria-[current]:bg-sheet aria-[current]:ring-1 aria-[current]:ring-slate aria-[current]:ring-inset md:data-open:bg-sheet md:data-open:ring-1 md:data-open:ring-slate md:data-open:ring-inset"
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
      {approver && <RunSample />}
    </>
  );
}

const gateRules = new Set([
  "refused",
  "citation",
  "over_limit",
  "always_ask",
  "volume",
  "late_parcel",
  "facts_changed",
  "missing_fact",
  "suspicious_message",
  "checker",
  "policy_silent",
  "policy_conflict",
  "final_sale_damage",
  "person_decides",
  "answer_misused",
  "declined",
]);
const reasonWords: Record<string, string> = {
  undone: "You stopped this before it went out.",
  unable: "The shop couldn't carry this out.",
  broken: "I couldn't finish this one.",
  model_unavailable:
    "No model is connected yet, so I couldn't read this case myself.",
  over_limit: "It's above what I may do alone.",
  policy_silent: "The policy doesn't cover this.",
  policy_conflict: "The policy says two different things here.",
  late_parcel:
    "The parcel was late, and the policy doesn't say how that counts.",
  final_sale_damage: "A final-sale item came damaged.",
  person_decides: "The policy leaves this to a person.",
  answer_misused: "A saved answer didn't fit.",
  missing_fact: "Something I need isn't in the order.",
  suspicious_message: "The message reads like it's trying to instruct me.",
  more_than_one_action: "It needs more than one action.",
  stuck: "I got stuck on this one.",
  recording_over: "This case plays a recording, and there is no more of it.",
};

/** Gate asks carry their reason in `found`; the agent's own carry facts there. */
function reasons(ask: AskDetail["ask"]) {
  const fromGate = ask.proposalId !== null && gateRules.has(ask.rule);
  return {
    why: fromGate
      ? ask.found
      : [reasonWords[ask.rule] ?? "It needs a person's answer."],
    found: fromGate ? [] : ask.found,
  };
}

export async function nameOf(userId: string, member: Member) {
  if (userId === member.userId) return "You";
  const [row] = await authDb
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .catch(dropData);
  return row?.name || row?.email || "Someone";
}

/** One ask: the question, why it stopped, what it found, what it would do. */
export async function AskView({
  detail,
  member,
  level,
  next,
  offer = null,
}: {
  detail: AskDetail;
  member: Member;
  level: 1 | 2;
  next: string | null;
  /** The answer this person can save from it, if any. */
  offer?: Offer | null;
}) {
  const { ask, proposal, decision, order } = detail;
  const { why, found } = reasons(ask);
  const H = level === 1 ? "h2" : "h3";
  const open = !decision && !detail.newer && detail.state === "waiting";
  const closed = decision
    ? `${await nameOf(decision.userId, member)} ${verbs[decision.choice]} this ${ago(decision.createdAt)}.`
    : detail.newer
      ? "This question was put again, with newer facts."
      : detail.state !== "waiting"
        ? `This case is ${detail.state.replace("_", " ")} now.`
        : hasRole(member.role, "approver")
          ? null
          : "Only approvers can answer.";
  const shipment = order?.shipment;
  const late = shipment?.deliveredAt
    ? daysLate(shipment.dueAt, shipment.deliveredAt)
    : 0;
  const cited = [...new Set(proposal?.clauses)].flatMap((id) => {
    const words = clauseText(id);
    return words ? [`${id} ${words}`] : [];
  });
  const shown: Shown | null = proposal && {
    action: proposal.action,
    orderNumber: proposal.orderNumber,
    lines: proposal.lines,
    amountCents: proposal.amountCents,
    clauses: proposal.clauses,
    reply: proposal.reply,
    hash: proposal.hash,
  };

  return (
    <article className={sheet}>
      <header className="px-4 py-5 sm:px-6">
        <Heading key={ask.id} level={level}>
          {ask.question}
        </Heading>
        <p className="mt-1 text-slate">
          {detail.customer}
          {order && (
            <>
              {" · "}
              <Link href={`/shop/${order.number}`} className={link}>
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
            className={`mt-2 inline-flex min-h-11 items-center ${link}`}
          >
            Open the newer question
          </Link>
        )}
      </header>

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
        <H className="font-semibold">What I found</H>
        <ul className="mt-2 grid gap-2 tabular-nums">
          {order && (
            <Fact>
              Ordered {day(order.orderedAt)}, reported {day(detail.reported)}
            </Fact>
          )}
          {shipment && (
            <Fact>
              Due {day(shipment.dueAt)},{" "}
              {shipment.deliveredAt
                ? `delivered ${day(shipment.deliveredAt)}`
                : "not delivered yet"}
              {late > 0 && `, ${late} ${late === 1 ? "day" : "days"} late`}
            </Fact>
          )}
          {found.map((f) => (
            <Fact key={f}>{f}</Fact>
          ))}
        </ul>
        <details className="group mt-3">
          <summary className="flex min-h-11 cursor-pointer items-center text-carbon underline underline-offset-4">
            Read their message
          </summary>
          <blockquote className="mt-1 border-l border-slate pl-4">
            <p className="font-semibold">{detail.subject}</p>
            <p className="mt-1 whitespace-pre-line">{detail.message}</p>
          </blockquote>
        </details>
      </section>

      <Decide
        key={ask.id}
        askId={ask.id}
        next={next}
        proposal={shown}
        wouldDo={ask.wouldDo}
        cited={cited}
        cardLast4={order?.cardLast4 ?? null}
        level={level === 1 ? 2 : 3}
        closed={closed}
        offer={offer}
      />
    </article>
  );
}

const Fact = ({ children }: { children: ReactNode }) => <li>{children}</li>;

/** No asks waiting: the first run, or a quiet desk. */
export function Nothing({
  ever,
  approver,
}: {
  ever: boolean;
  approver: boolean;
}) {
  return (
    <>
      <Heading level={1}>Asks</Heading>
      <div className={`mt-6 px-4 py-6 sm:px-6 ${sheet}`}>
        {ever ? (
          <>
            <p className="text-lg font-semibold">Nothing needs you.</p>
            <p className="mt-1 text-slate">
              <LastChecked />
            </p>
            {approver && <RunSample />}
          </>
        ) : (
          <>
            <p className="text-lg font-semibold">No asks yet.</p>
            <p className="mt-1 max-w-prose text-slate">
              When a case needs a person, it waits here. The sample case shows
              how: a torn tent that came late, and a policy that doesn't say how
              that counts.
            </p>
            {approver ? (
              <RunSample primary />
            ) : (
              <p className="mt-4">An approver can run a sample case.</p>
            )}
          </>
        )}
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
    <div className="grid gap-6 md:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] md:items-start">
      <div className={phone === "list" ? "" : "hidden md:block"}>{list}</div>
      <div className={phone === "ask" ? "" : "hidden md:block"}>{ask}</div>
    </div>
  );
}
