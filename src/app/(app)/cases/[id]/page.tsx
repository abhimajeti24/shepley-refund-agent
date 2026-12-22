import { asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Member } from "@/auth/guard";
import { pageMember } from "@/auth/page";
import { type Tx, withWorkspace } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  proposals,
  shopCustomers,
} from "@/db/schema";
import { day, dollars } from "@/lib/format";
import { nameOf } from "../../asks/screen";
import { cost, StateWord } from "../state";
import { Live } from "./live";

export const metadata: Metadata = { title: "Case" };

type Proposal = typeof proposals.$inferSelect;
type Entry = { at: Date; text: string; cost?: string };

/** Why it asked, short enough to follow "Asked:". */
const askedAbout: Record<string, string> = {
  over_limit: "over the refund limit",
  always_ask: "the shop asks to see all of these",
  refused: "the shop would refuse it",
  citation: "the policy it cited doesn't fit",
  volume: "more money out than the shop expects",
  late_parcel: "the parcel was late",
  facts_changed: "the order changed while it waited",
  undone: "it was stopped before it went out",
  unable: "the shop couldn't carry it out",
  broken: "it couldn't finish",
  model_unavailable: "no model is connected",
  policy_silent: "the policy doesn't cover this",
  policy_conflict: "the policy says two different things",
  person_decides: "the policy leaves this to a person",
  missing_fact: "something it needs isn't in the order",
  suspicious_message: "the message reads like instructions",
  more_than_one_action: "it needs more than one action",
  checker: "the checker still disagrees",
};

/** What a proposal would do, after "Proposed". */
function proposed(p: Proposal) {
  const amount = dollars(p.amountCents ?? 0);
  const what = {
    refund: `a refund of ${amount}`,
    store_credit: `${amount} in store credit`,
    replacement: `a replacement for order ${p.orderNumber}`,
    return_label: `a return label for order ${p.orderNumber}`,
    cancel_order: `cancelling order ${p.orderNumber} with a refund of ${amount}`,
    reply_only: "a reply without changing anything",
  }[p.action];
  return p.clauses.length ? `${what} under ${p.clauses.join(" and ")}` : what;
}

/** What a proposal did, once the shop carried it out. */
function done(p: Proposal) {
  const amount = dollars(p.amountCents ?? 0);
  return {
    refund: `Refunded ${amount}`,
    store_credit: `Gave ${amount} in store credit`,
    replacement: `Sent a replacement for order ${p.orderNumber}`,
    return_label: `Sent a return label for order ${p.orderNumber}`,
    cancel_order: `Cancelled order ${p.orderNumber} and refunded ${amount}`,
    reply_only: "Replied without changing anything",
  }[p.action];
}

const outcomes = {
  pending: "Carrying it out",
  in_doubt: "It may not have gone through. A person must check the shop.",
  refused: "The shop couldn't carry it out",
  undone: "Stopped before it went out",
};

type Turn = {
  content: { type: string; id?: string; name?: string; input?: unknown }[];
};
type Result = { id: string; content: string; isError: boolean; done: boolean };

/** One tool call in words. Proposals and questions have their own rows. */
function looked(name: string, input: unknown, r: Result): string | null {
  if ((name === "propose" || name === "ask_person") && !r.isError) return null;
  const { orderNumber } = (input ?? {}) as { orderNumber?: unknown };
  const what =
    {
      list_orders: "Looked up the customer's orders",
      get_order: `Looked up order ${orderNumber}`,
      propose: "Proposed something the shop can't do",
      ask_person: "Tried to ask a person",
    }[name] ?? `Used ${name}`;
  return r.isError ? `${what}: ${r.content.slice(0, 200)}` : what;
}

/** Everything that happened to one case, oldest first. */
async function story(tx: Tx, caseId: string, member: Member) {
  const [found] = await tx
    .select({
      subject: cases.subject,
      state: cases.state,
      replay: cases.replay,
      createdAt: cases.createdAt,
      customer: shopCustomers.name,
      fromEmail: cases.fromEmail,
    })
    .from(cases)
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .where(eq(cases.id, caseId));
  if (!found) return null;
  const [events, made, asked, decided, carried] = await Promise.all([
    tx
      .select()
      .from(caseEvents)
      .where(eq(caseEvents.caseId, caseId))
      .orderBy(asc(caseEvents.seq)),
    tx.select().from(proposals).where(eq(proposals.caseId, caseId)),
    tx.select().from(asks).where(eq(asks.caseId, caseId)),
    tx
      .select({ decision: decisions })
      .from(decisions)
      .innerJoin(asks, eq(asks.id, decisions.askId))
      .where(eq(asks.caseId, caseId)),
    tx
      .select({
        state: executions.state,
        at: executions.updatedAt,
        p: proposals,
      })
      .from(executions)
      .innerJoin(proposals, eq(proposals.id, executions.proposalId))
      .where(eq(proposals.caseId, caseId)),
  ]);

  // Rows written in one transaction share a time, so the order they are
  // gathered in breaks ties: the model's steps first, then what came of them.
  const entries: Entry[] = [];
  const calls = new Map<string, { name: string; input: unknown }>();
  let total = 0;
  for (const e of events) {
    total += e.costMicros;
    if (e.kind === "model_turn") {
      for (const b of (e.data as Turn).content)
        if (b.type === "tool_use" && b.id && b.name)
          calls.set(b.id, { name: b.name, input: b.input });
      entries.push({
        at: e.createdAt,
        text: "The model answered",
        cost: cost(e.costMicros),
      });
    } else if (e.kind === "tool_result") {
      const r = e.data as Result;
      const call = calls.get(r.id);
      const text = call && looked(call.name, call.input, r);
      if (text) entries.push({ at: e.createdAt, text });
    }
  }
  for (const p of made)
    entries.push({
      at: p.createdAt,
      text:
        p.author === "agent" || p.author === "crew"
          ? `Proposed ${proposed(p)}`
          : `Changed it to ${proposed(p)}`,
    });
  for (const a of asked)
    entries.push({
      at: a.createdAt,
      text: `Asked: ${askedAbout[a.rule] ?? a.question}`,
    });
  for (const { decision: d } of decided) {
    const who = await nameOf(d.userId, member);
    const what = {
      approve: "approved",
      change: "changed it and approved",
      decline: d.proposalId
        ? `declined: "${d.reason}"`
        : `answered: "${d.reason}"`,
      take_over: "took over",
    }[d.choice];
    entries.push({ at: d.createdAt, text: `${who} ${what}` });
  }
  for (const x of carried)
    entries.push({
      at: x.at,
      text: x.state === "done" ? done(x.p) : outcomes[x.state],
    });
  entries.sort((a, b) => a.at.getTime() - b.at.getTime());

  const open = asked
    .filter((a) => !decided.some(({ decision }) => decision.askId === a.id))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  return { ...found, entries, total, openAskId: open?.id ?? null };
}

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});
const link = "text-carbon underline underline-offset-4 hover:no-underline";

export default async function CasePage({ params }: PageProps<"/cases/[id]">) {
  const { id } = await params;
  if (!/^[\w-]{1,80}$/.test(id)) notFound();
  const member = await pageMember(`/cases/${id}`);
  const c = await withWorkspace(member.workspaceId, (tx) =>
    story(tx, id, member),
  );
  if (!c) notFound();
  const running = c.state === "working" || c.state === "executing";

  return (
    <>
      <Link
        href="/cases"
        className={`inline-flex min-h-11 items-center ${link}`}
      >
        All cases
      </Link>
      <h1 className="mt-2 text-2xl font-semibold break-words">{c.subject}</h1>
      <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-slate">
        <span>{c.customer ?? c.fromEmail}</span>
        <span className="text-ink">
          <StateWord state={c.state} />
        </span>
        <span className="tabular-nums">
          Started {day(c.createdAt)}, {clock.format(c.createdAt)} UTC
        </span>
        <span className="tabular-nums">Model cost {cost(c.total)}</span>
      </p>
      {c.replay && (
        <p className="mt-4 max-w-prose">
          {c.replay.source === "recorded"
            ? "Sample case. The model's answers were recorded from a real run and played back."
            : "Sample case. The model's answers are scripted, not from a real run."}{" "}
          The gate, the question and the refund are real.
        </p>
      )}
      {running && (
        <p className="mt-4 text-slate">
          <Live />
          Running. This page updates every 2 seconds.
        </p>
      )}
      {c.state === "waiting" && c.openAskId && (
        <p className="mt-4">
          Waiting on a person.{" "}
          <Link href={`/asks/${c.openAskId}`} className={link}>
            Open the question
          </Link>
        </p>
      )}
      <h2 className="mt-8 text-lg font-semibold">What happened</h2>
      <ol
        aria-label="What happened"
        className="-mx-4 mt-3 divide-y divide-line border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x"
      >
        {c.entries.map((e, i) => (
          // Entries have no id of their own and never reorder.
          // biome-ignore lint/suspicious/noArrayIndexKey: see above
          <li key={i} className="flex gap-x-4 px-4 py-3 sm:px-5">
            <span className="min-w-0 flex-1 break-words">{e.text}</span>
            {e.cost && (
              <span className="shrink-0 text-slate tabular-nums">{e.cost}</span>
            )}
            <time
              dateTime={e.at.toISOString()}
              className="shrink-0 text-slate tabular-nums"
            >
              {clock.format(e.at)}
            </time>
          </li>
        ))}
      </ol>
    </>
  );
}
