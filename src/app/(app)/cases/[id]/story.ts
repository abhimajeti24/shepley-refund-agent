import { and, asc, desc, eq, ne } from "drizzle-orm";
import { wasUndone } from "@/agent/cases";
import { arrival } from "@/api/arrival";
import { type Facts, factsOf } from "@/asks/asks";
import { orderChanged } from "@/asks/question";
import type { Member } from "@/auth/guard";
import { nameOf } from "@/auth/names";
import type { Tx } from "@/db/client";
import {
  asks,
  caseEvents,
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopCustomers,
  shopOrders,
} from "@/db/schema";
import {
  actionNouns,
  day,
  didWhat,
  leftAsIs,
  money,
  plural,
  shownNow,
  underReply,
  verbs,
} from "@/lib/format";
import { latestVersion, usedOn } from "@/memory/queries";
import { forPeople } from "@/shop/actions";
import { bookOf } from "@/shop/book";
import { doneByHand } from "@/shop/by-hand";
import { type Sent, sentElsewhere, sentOf, unsettled } from "@/shop/sent";
import { type Currency, currencyIn, storeOf } from "@/shop/store";
import { cost } from "../state";
import { crewRows, proposed, type Row } from "./crew";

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
type Entry = Row & {
  at: Date;
  cost?: string;
  used?: Used;
  /** Whether the quote is the finished reply, for somebody to pass on. */
  reply?: boolean;
};

/** Why it asked, short enough to follow "Asked:". */
export const askedAbout: Record<string, string> = {
  over_limit: "over the shop's limit",
  always_ask: "the shop asks to see all of these",
  refused: "the shop would refuse it",
  citation: "the policy it cited doesn't fit",
  own_clause: "it rests on the shop's own clause",
  volume: "more money out than the shop expects",
  late_parcel: "the parcel was late",
  facts_changed: "the order changed while it waited",
  undone: "it was stopped before it went out",
  unable: "the shop couldn't carry it out",
  taken_back: "it was stopped before the case closed",
  not_closed: "something else on the case may have gone out",
  broken: "it couldn't finish",
  in_doubt: "nobody can tell whether it went out",
  model_unavailable: "no model is connected",
  policy_silent: "the policy doesn't cover this",
  policy_conflict: "the policy says two different things",
  final_sale_damage: "a final-sale item came damaged",
  person_decides: "the policy leaves this to a person",
  answer_misused: "a saved answer didn't fit",
  off_record: "the order itself doesn't bear it out",
  missing_fact: "something it needs isn't in the order",
  suspicious_message: "the message reads like instructions",
  declined: "a person said no to this before",
  more_than_one_action: "it needs more than one action",
  stuck: "it got stuck",
  recording_over: "the recording ended",
  no_due_date: "the parcel has no due date",
  real_shop: "a person approves everything in a real shop",
  shopify_down: "the orders could not be copied from Shopify",
  store_gone: "Shopify no longer lets it in",
  site_stopped: "Shepley was stopped for all shops",
  ai_stopped: "Shepley's AI was stopped",
  no_allowance: "the shop had no AI to go on with",
  does_not_fit: "an order it can't work on",
  unseen_order: "an order it can't see",
  checker: "the checker still disagrees",
};

/** Asked for their own reason, whatever changed on the order meanwhile. */
const ownReason = [
  "facts_changed",
  "undone",
  "broken",
  "unable",
  "taken_back",
  "not_closed",
  "in_doubt",
  "shopify_down",
  "store_gone",
  "site_stopped",
  "ai_stopped",
  "no_allowance",
];

/** What a proposal did, once the shop or its staff carried it out. */
export function done(
  p: Pick<Proposal, "action" | "amountCents" | "orderNumber">,
  currency: Currency,
  /** In a store, staff do some things themselves. */
  inStore = false,
) {
  const amount = money(p.amountCents ?? 0, currency);
  if (inStore && doneByHand(p.action))
    return {
      store_credit: `Staff gave ${amount} in store credit in Shopify`,
      replacement: `Staff sent a replacement for order ${p.orderNumber} in Shopify`,
      return_label: `Staff sent a return label for order ${p.orderNumber} in Shopify`,
    }[p.action];
  // Shopify gives back what is left when its turn comes. Staff may have given a
  // part back themselves a moment before.
  if (inStore && p.action === "cancel_order")
    return `Cancelled order ${p.orderNumber} and refunded all that was left of it`;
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
  undone: "The order had changed, so it didn't go out",
};

type Carried = Pick<typeof executions.$inferSelect, "state" | "sentAt"> & {
  p: Pick<Proposal, "action" | "amountCents" | "orderNumber">;
};

/**
 * What became of it in a store, where what was only claimed has sent nothing. The
 * shop is not said to have refused what was replaced or handed over.
 */
const inStore = (
  state: Exclude<Sent["state"], "done">,
  sentAt: Date | null,
): string => {
  if (state === "refused")
    return sentAt
      ? "Shepley sends nothing more for this case"
      : "It didn't go out";
  if (state === "pending" && !sentAt) return "Nothing has gone out yet";
  return outcomes[state];
};

/** What Shopify showed when a person said whether it went out, if anybody did. */
export const wordOf = (
  decided: { askId: string; choice: string }[],
  events: { kind: string; data: unknown }[],
  choice: "went_out" | "take_over" = "went_out",
): string | null => {
  const word = decided.find((d) => d.choice === choice);
  if (!word) return null;
  type Said = { askId?: string; shown?: string };
  const said = events
    .filter((e) => e.kind === "decision")
    .map((e) => e.data as Said)
    .find((d) => d.askId === word.askId);
  return said?.shown ?? "nothing";
};
/** That it rests on their word, or null where Shopify showed it too. */
export const onTheirWord = (
  shown: string | null,
  action: Proposal["action"],
) =>
  shown === null || shown === "done"
    ? null
    : `A person said that the ${actionNouns[action]} went out. ${
        {
          under_way: "Shopify showed its money still on the way.",
          unfinished:
            "Shopify showed something of it, but not that it was finished.",
          other: "Shepley did not see in Shopify that it did.",
        }[shown] ?? "Shepley did not see it in Shopify."
      }`;
/** What became of a proposal that was to be carried out. Never in the words of anybody. */
export function cameOfIt(
  { state, sentAt, p }: Carried,
  /** What Shopify showed when a person said that it went out: see `wordOf`. */
  word: string | null,
  currency: Currency,
  store: boolean,
): string {
  if (state !== "done") return store ? inStore(state, sentAt) : outcomes[state];
  return onTheirWord(word, p.action) ?? done(p, currency, store);
}
/** Whether Shopify could not be asked when a person said that it didn't. */
export const unasked = (shown: string | null) =>
  shown === "away" || shown === "gone";

/** What the last copy shows of something that a person said didn't go out. */
export function turnedUp(sent: Sent | null, currency: Currency): string | null {
  if (sent?.state !== "refused") return null;
  const { p, written } = sent;
  if (written)
    return `Shopify shows the refund of ${money(p.amountCents ?? 0, currency)} on order ${p.orderNumber} after all.`;
  return cancelledNow(sent);
}
/** By whom is not in a copy. */
const cancelledNow = ({ p, orderStatus }: Sent) =>
  p.action === "cancel_order" && orderStatus === "cancelled"
    ? `Shopify shows order ${p.orderNumber} as cancelled now.`
    : null;
/** What the last copy shows of something that nobody has answered for yet. */
export const foundSince = (sent: Sent | null): string | null =>
  !unsettled(sent)
    ? null
    : sent.written
      ? shownNow(sent.p.action)
      : cancelledNow(sent);

/** That money may be on its way there: a copy writes down only what arrived. */
export const stillOpen = ({ p, orderMisfit }: Sent) =>
  orderMisfit?.includes("refund_open")
    ? `The last copy from Shopify shows a refund on order ${p.orderNumber} that gave no money back, or not yet.`
    : null;
const LOOK_THERE = "Look there before you refund anything.";
const openFirst = (sent: Sent) => {
  const open = stillOpen(sent);
  return open && `${open} Look at it there before you refund anything.`;
};

/** What their "It didn't go out" comes to, with what a later copy shows. */
export function didntGoOut(
  sent: Sent,
  currency: Currency,
  /** What Shopify showed when they said so: see `wordOf`. */
  shown: string | null,
): string {
  const later = turnedUp(sent, currency);
  return [
    `A person said that the ${actionNouns[sent.p.action]} didn't go out.`,
    !later && unasked(shown) && "Shopify could not be asked then.",
    later,
    stillOpen(sent),
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * What whoever has it then needs to know first. They are about to do it by hand, so
 * nothing here may send them to pay for what went out after all.
 */
export function leftToDo(
  sent: Sent,
  currency: Currency,
  {
    unseen,
    neverAsked,
  }: {
    /** Why it does not know what stands on the order, if it doesn't. */
    unseen: "asked just now" | "not in the copy" | null;
    neverAsked: boolean;
  },
): string[] {
  const { action, orderNumber } = sent.p;
  const shows = turnedUp(sent, currency);
  const open = openFirst(sent);
  return [
    shows
      ? `${shows} ${LOOK_THERE}`
      : `Look at order ${orderNumber} in Shopify first. This ${actionNouns[action]} can still turn up there.`,
    open,
    unseen &&
      !shows &&
      (unseen === "asked just now"
        ? `Shepley could not see order ${orderNumber} in Shopify just now, so it does not know what stands there.`
        : `The last copy from Shopify did not show order ${orderNumber} for this customer, so Shepley does not know what stands there.`),
    neverAsked &&
      !shows &&
      "Shopify could not be asked when a person said that it didn't go out.",
    `Shepley sends nothing more for this case, and released no reply.${shows || open ? "" : " If it isn't there, do in Shopify what is still to do."}`,
  ].filter((text) => typeof text === "string");
}

/** The same of something that nobody has answered for yet. */
function notKnown(sent: Sent): string[] {
  const shows = foundSince(sent);
  const open = openFirst(sent);
  return [
    shows
      ? `${shows} ${LOOK_THERE}`
      : `Nobody knows whether this ${actionNouns[sent.p.action]} went out. Look at order ${sent.p.orderNumber} in Shopify before you refund anything.`,
    ...(open ? [open] : []),
  ];
}

/**
 * What the order of a draft has had already, whoever gave it. By numbers alone:
 * connected apps hear it too.
 */
function hadAlready(
  number: number,
  { status, refundedCents, storeCreditCents, returnLabels }: Facts,
  replacements: number,
  currency: Currency,
): string | null {
  const had = [
    status === "cancelled" && "cancelled",
    refundedCents && `${money(refundedCents, currency)} refunded`,
    storeCreditCents &&
      `${money(storeCreditCents, currency)} given in store credit`,
    replacements && `${plural(replacements, "replacement")} sent`,
    returnLabels && `${plural(returnLabels, "return label")} made`,
  ].filter(Boolean);
  return had.length
    ? `Already on order ${number}: ${had.join(", ")}. Look whether that covers this before you give more.`
    : null;
}

/** What other cases did on the order of the last draft, or still may have. */
async function byOthers(
  tx: Tx,
  caseId: string,
  customerId: string | null,
  currency: Currency,
  /** Whether nothing was sent for this case itself, which tells enough. */
  alone: boolean,
): Promise<string[]> {
  // The number in a reply was never looked up.
  const [draft] = await tx
    .select({ id: shopOrders.id, number: shopOrders.number })
    .from(proposals)
    .innerJoin(shopOrders, eq(shopOrders.number, proposals.orderNumber))
    .where(
      and(eq(proposals.caseId, caseId), ne(proposals.action, "reply_only")),
    )
    .orderBy(desc(proposals.createdAt))
    .limit(1);
  const had =
    draft && alone
      ? hadAlready(
          draft.number,
          await factsOf(tx, caseId, draft.number),
          await tx.$count(
            shopActions,
            and(
              eq(shopActions.orderId, draft.id),
              eq(shopActions.kind, "replacement"),
            ),
          ),
          currency,
        )
      : null;
  // Without a draft it can be about any of theirs. What was given is to be seen in
  // Shopify then, but what nobody knows of is not.
  const orders = draft
    ? [draft]
    : customerId
      ? await tx
          .select({ number: shopOrders.number })
          .from(shopOrders)
          .where(eq(shopOrders.customerId, customerId))
      : [];
  const others = await sentElsewhere(
    tx,
    caseId,
    orders.map((o) => o.number),
  );
  return [
    ...(had ? [had] : []),
    ...others.map(({ says, open, number }) =>
      open
        ? `${says} Look at order ${number} in Shopify before you refund anything.`
        : says,
    ),
  ];
}

/**
 * What has to be known before anybody does something for the case by hand. Its page
 * and the connected apps both ask here, so that neither sends somebody to pay for
 * what went out. Nothing in a sample shop.
 */
export async function toKnow(
  tx: Tx,
  caseId: string,
  /** Whether Shopify was asked for the orders just now, and gave none. */
  noCopy = false,
): Promise<{
  /** Whether nothing of it goes out any more, as a person said that it didn't. */
  over: boolean;
  first: string[];
}> {
  const store = await storeOf(tx);
  const [found] = await tx
    .select({
      state: cases.state,
      customerId: cases.customerId,
      blankedAt: cases.blankedAt,
    })
    .from(cases)
    .where(eq(cases.id, caseId));
  if (!store || !found) return { over: false, first: [] };
  const currency = currencyIn(store);
  /** Whether a person has it, or is asked: then it may be done by hand. */
  const theirs = found.state === "waiting" || found.state === "taken_over";
  const decided = await tx
    .select({
      askId: decisions.askId,
      choice: decisions.choice,
      action: proposals.action,
    })
    .from(decisions)
    .innerJoin(asks, eq(asks.id, decisions.askId))
    .leftJoin(proposals, eq(proposals.id, decisions.proposalId))
    .where(eq(asks.caseId, caseId))
    .orderBy(asc(asks.createdAt));
  const sent = await sentOf(tx, caseId);
  const events = await tx
    .select({ kind: caseEvents.kind, data: caseEvents.data })
    .from(caseEvents)
    .where(and(eq(caseEvents.caseId, caseId), eq(caseEvents.kind, "decision")));
  const first: string[] = [];
  if (sent?.state === "refused")
    first.push(
      ...leftToDo(sent, currency, {
        unseen: noCopy
          ? "asked just now"
          : // Nor does a copy tell of an order that Shopify left out of it. Once the
            // words of a case are deleted its order may be too, which says nothing
            // of Shopify.
            !found.blankedAt &&
              (sent.orderHidden || sent.customerId !== found.customerId)
            ? "not in the copy"
            : null,
        neverAsked: unasked(wordOf(decided, events, "take_over")),
      }),
    );
  // While it is being carried out nobody has to know, but for what was found.
  else if (unsettled(sent)) {
    if (theirs || sent.state === "in_doubt" || foundSince(sent))
      first.push(...notKnown(sent));
  } else if (theirs && sent && !doneByHand(sent.p.action)) {
    // It went out while somebody took the case over.
    const came = cameOfIt(sent, wordOf(decided, events), currency, true);
    first.push(
      `${came.endsWith(".") ? came : `${came}.`} Shepley released no reply.`,
    );
  } else if (theirs) {
    // Staff said so, and the case did not close on it.
    const undone: boolean[] = [];
    for (const { askId, action } of decided)
      if (action && doneByHand(action))
        undone.push(await wasUndone(tx, caseId, askId));
    if (undone.includes(false))
      first.push(
        "Staff said that this is done in Shopify. Shepley did not close the case with it, so no reply was released.",
      );
    else if (undone.length)
      first.push(
        "Staff said that this is done in Shopify, and then stopped it here. Look there before you do it again.",
      );
  }
  if (theirs)
    first.push(
      ...(await byOthers(tx, caseId, found.customerId, currency, !sent)),
    );
  return { over: sent?.state === "refused", first };
}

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
export async function story(
  tx: Tx,
  caseId: string,
  member: Member,
  /** Whether Shopify was asked for the orders just now, and gave none. */
  noCopy = false,
) {
  const [found] = await tx
    .select({
      subject: cases.subject,
      state: cases.state,
      replay: cases.replay,
      createdAt: cases.createdAt,
      customerId: cases.customerId,
      customer: shopCustomers.name,
      fromEmail: cases.fromEmail,
      arrived: arrival,
    })
    .from(cases)
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .where(eq(cases.id, caseId));
  if (!found) return null;
  // One after another: the next major version of pg refuses a second query
  // while one is running in the same transaction.
  const book = await bookOf(tx, caseId);
  const { currency } = book;
  const events = await tx
    .select()
    .from(caseEvents)
    .where(eq(caseEvents.caseId, caseId))
    .orderBy(asc(caseEvents.seq));
  const made = await tx
    .select()
    .from(proposals)
    .where(eq(proposals.caseId, caseId));
  const asked = await tx
    .select()
    .from(asks)
    .where(eq(asks.caseId, caseId))
    .orderBy(asc(asks.createdAt));
  const decided = await tx
    .select({ decision: decisions, about: asks.proposalId, rule: asks.rule })
    .from(decisions)
    .innerJoin(asks, eq(asks.id, decisions.askId))
    .where(eq(asks.caseId, caseId))
    .orderBy(asc(asks.createdAt));
  const carried = await tx
    .select({
      state: executions.state,
      sentAt: executions.sentAt,
      at: executions.updatedAt,
      p: proposals,
    })
    .from(executions)
    .innerJoin(proposals, eq(proposals.id, executions.proposalId))
    .where(eq(proposals.caseId, caseId));

  // Rows written in one transaction share a time, so the order they are
  // gathered in breaks ties: the model's steps first, then what came of them.
  const entries: Entry[] = [];
  const { arrived } = found;
  if (arrived)
    entries.push({
      at: found.createdAt,
      text: { api: "Arrived through the API", typed: "Typed in by staff" }[
        arrived
      ],
    });
  const calls = new Map<string, { name: string; input: unknown }>();
  let total = 0;
  const crew = crewRows(book);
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
  // What a person chose where nobody had drafted anything. One row tells it,
  // with who it was.
  const undrafted = asked.filter((a) => !a.proposalId).map((a) => a.id);
  const chosen = new Map(
    decided.flatMap(({ decision: d }) => {
      const p = made.find((p) => p.id === d.proposalId);
      return p && undrafted.includes(d.askId) ? [[d.askId, p]] : [];
    }),
  );
  const own = [...chosen.values()];
  // The crew's saved draft already has its row: the Resolver's.
  for (const p of made.filter((p) => p.author !== "crew" && !own.includes(p)))
    entries.push({
      at: p.createdAt,
      text:
        p.author === "agent"
          ? `Proposed ${proposed(p, currency)}`
          : `Changed it to ${proposed(p, currency)}`,
    });
  const store = (await storeOf(tx)) !== null;
  for (const [i, a] of asked.entries()) {
    // Every question of a store tells what changed. After a no, that is not why
    // it was asked: nothing goes out alone there.
    const afterNo =
      store &&
      decided.some(
        ({ decision: d }) =>
          d.askId === asked[i - 1]?.id && d.choice === "decline",
      );
    const why =
      !afterNo && !ownReason.includes(a.rule) && a.found.includes(orderChanged)
        ? "Asked because the order changed"
        : "Asked";
    entries.push({
      at: a.createdAt,
      text: `${why}: ${askedAbout[a.rule] ?? a.question}`,
    });
  }
  for (const { decision: d, rule } of decided) {
    const who = await nameOf(d.userId, member);
    const p = chosen.get(d.askId);
    if (p) {
      entries.push({
        at: d.createdAt,
        text: `${who} chose ${proposed(p, currency)}`,
      });
      continue;
    }
    const agreed = made.find((p) => p.id === d.proposalId);
    if (rule === "in_doubt") {
      const word = didWhat(d.choice, true, false, true);
      entries.push({ at: d.createdAt, text: `${who} ${word}` });
      continue;
    }
    const yes =
      store && agreed && doneByHand(agreed.action)
        ? "said it is done in Shopify"
        : "approved";
    const what = {
      approve: yes,
      change: `changed it and ${yes}`,
      decline: d.proposalId
        ? `declined: "${d.reason}"`
        : `answered: "${d.reason}"`,
      take_over: "took over",
      went_out: verbs.went_out,
    }[d.choice];
    entries.push({ at: d.createdAt, text: `${who} ${what}` });
  }
  // With what a person made of their own choice after stopping it.
  const alone = new Set(own.map((p) => p.id));
  for (const { decision: d, about } of decided)
    if (about && alone.has(about) && d.proposalId) alone.add(d.proposalId);
  const word = wordOf(
    decided.map((d) => d.decision),
    events,
  );
  for (const x of carried) {
    const text = cameOfIt(x, word, currency, store);
    if (x.state !== "done") {
      entries.push({ at: x.at, text });
      continue;
    }
    // A reply that a person wrote alone, or that somebody has to pass on.
    const tells = arrived !== null || alone.has(x.p.id);
    entries.push({
      at: x.at,
      text,
      quote: tells ? x.p.reply : undefined,
      reply: tells,
      details: arrived ? [underReply[arrived]] : undefined,
    });
  }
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
  // The crew's steps repeat what it was told, and a person reads them here.
  const texts = await forPeople(
    tx,
    entries.map((e) => e.text),
  );
  for (const [i, e] of entries.entries()) e.text = texts[i];
  entries.sort((a, b) => a.at.getTime() - b.at.getTime());

  // One that was put again never gets an answer, so only the newest can be open.
  const newest = asked.at(-1);
  const answered = decided.some(
    ({ decision }) => decision.askId === newest?.id,
  );
  const { over, first } = await toKnow(tx, caseId, noCopy);
  // A case carries out one action at most.
  const stays = carried.flatMap(({ p, state }) =>
    state === "done" || state === "in_doubt" ? [leftAsIs(p.action, state)] : [],
  );
  return {
    ...found,
    policyVersion: book.policyVersion,
    limitsVersion: book.limitsVersion,
    entries,
    total,
    openAskId: (!answered && newest?.id) || null,
    declined: decided.some(({ decision }) => decision.choice === "decline"),
    stays: stays.join(" "),
    /** Whether nothing of it goes out any more, as a person said that it didn't. */
    over,
    /** What whoever has it now needs to know first. */
    left: first,
  };
}
