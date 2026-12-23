import { asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import type { Member } from "@/auth/guard";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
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
import { day, dollars, leftAsIs } from "@/lib/format";
import { latestVersion, usedOn } from "@/memory/queries";
import { WrongHere } from "../../answers/buttons";
import { nameOf } from "../../asks/screen";
import { cost, StateWord } from "../state";
import { crewRows, proposed, type Row } from "./crew";
import { Live } from "./live";

export const metadata: Metadata = { title: "Case" };

type Proposal = typeof proposals.$inferSelect;
/** A saved answer this case was closed on. */
type Used = {
  id: string;
  /** Who saved it and when. */
  by: string;
  /** The version it was last edited into. */
  newest: string | null;
  now: "in_use" | "wrong_here" | "stopped";
};
type Entry = Row & { at: Date; cost?: string; used?: Used };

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
  final_sale_damage: "a final-sale item came damaged",
  person_decides: "the policy leaves this to a person",
  answer_misused: "a saved answer didn't fit",
  missing_fact: "something it needs isn't in the order",
  suspicious_message: "the message reads like instructions",
  declined: "a person said no to this before",
  more_than_one_action: "it needs more than one action",
  stuck: "it got stuck",
  recording_over: "the recording ended",
  checker: "the checker still disagrees",
};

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
  const crew = crewRows();
  for (const e of events) {
    total += e.costMicros;
    // The single agent's steps name no role.
    if ((e.data as { role?: string }).role) {
      const row = crew(e.kind, e.data);
      if (row)
        entries.push({
          at: e.createdAt,
          ...row,
          cost: e.kind === "model_turn" ? cost(e.costMicros) : undefined,
        });
    } else if (e.kind === "model_turn") {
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
  // The crew's saved draft already has its row: the Resolver's.
  for (const p of made.filter((p) => p.author !== "crew"))
    entries.push({
      at: p.createdAt,
      text:
        p.author === "agent"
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
  for (const { answer: a, at } of await usedOn(tx, caseId)) {
    const newest = a.retiredAt ? await latestVersion(tx, a.id) : null;
    entries.push({
      at,
      text: "Used a saved answer",
      quote: a.ruling,
      used: {
        id: a.id,
        by: `${await nameOf(a.decidedBy, member)} saved this on ${day(a.createdAt)}`,
        newest: newest?.id ?? null,
        now: a.retiredAt
          ? "stopped"
          : !a.wrongAt
            ? "in_use"
            : a.wrongCase === caseId
              ? "wrong_here"
              : "stopped",
      },
    });
  }
  entries.sort((a, b) => a.at.getTime() - b.at.getTime());

  const open = asked
    .filter((a) => !decided.some(({ decision }) => decision.askId === a.id))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())[0];
  // A case carries out one action at most.
  const stays = carried.flatMap(({ p, state }) =>
    state === "done" || state === "in_doubt" ? [leftAsIs(p.action, state)] : [],
  );
  return {
    ...found,
    entries,
    total,
    openAskId: open?.id ?? null,
    declined: decided.some(({ decision }) => decision.choice === "decline"),
    stays: stays.join(" "),
  };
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
  const approver = hasRole(member.role, "approver");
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
          {c.replay.recordedOn
            ? `Replayed from a real crew run on ${day(new Date(c.replay.recordedOn))}. The order number and dates are this sample's. The cost shown is the recorded run's: playing it back spends nothing.`
            : "Sample case. The model's answers are scripted, not from a real run. The gate, the question and the refund are real."}
          {c.declined &&
            c.replay.afterNo &&
            ` What the crew did after your no is recorded too, for the reason “${c.replay.afterNo.reason}”. It did not read yours.`}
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
          <li key={i} className="px-4 py-3 break-words sm:px-5">
            <div className="flex gap-x-4">
              <span className="min-w-0 flex-1">
                {/* Pink is for what was remembered. */}
                {e.used ? (
                  <mark className="rounded-sm bg-pink box-decoration-clone px-1.5 py-0.5 text-on-fill">
                    {e.text}
                  </mark>
                ) : (
                  e.text
                )}
              </span>
              {e.cost && (
                <span className="shrink-0 text-slate tabular-nums">
                  {e.cost}
                </span>
              )}
              <time
                dateTime={e.at.toISOString()}
                className="shrink-0 text-slate tabular-nums"
              >
                {clock.format(e.at)}
              </time>
            </div>
            {/* Under the row at full width, so a phone does not squeeze it. */}
            {e.quote && (
              <blockquote className="mt-2 max-w-prose rounded-sm border border-line bg-sheet px-3 py-2 whitespace-pre-wrap">
                {e.quote}
              </blockquote>
            )}
            {e.used && (
              <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-1">
                <Link
                  href={`/answers/${e.used.id}`}
                  className={`inline-flex min-h-11 items-center ${link}`}
                >
                  {e.used.by}
                </Link>
                {e.used.now === "stopped" ? (
                  <p className="w-full">
                    {e.used.newest ? (
                      <>
                        This answer was edited since.{" "}
                        <Link
                          href={`/answers/${e.used.newest}`}
                          className={link}
                        >
                          Open the newest version
                        </Link>
                      </>
                    ) : (
                      "This answer is no longer used."
                    )}
                  </p>
                ) : (
                  (approver || e.used.now === "wrong_here") && (
                    <WrongHere
                      id={e.used.id}
                      caseId={id}
                      stopped={e.used.now === "wrong_here"}
                      stays={c.stays}
                    />
                  )
                )}
              </div>
            )}
            {!!e.details?.length && (
              // Not a list: the timeline's list items are its rows.
              <div className="mt-1 max-w-prose space-y-1 text-sm text-slate">
                {e.details.map((d, n) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: recorded, never reordered
                  <p key={n}>{d}</p>
                ))}
              </div>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}
