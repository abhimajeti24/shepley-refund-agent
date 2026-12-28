import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { byHand } from "@/asks/by-hand";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { type CrewSignals, signalsIn } from "@/crew/run";
import type { Tx } from "@/db/client";
import {
  answers,
  answerUses,
  asks,
  caseEvents,
  cases,
  decisions,
  limits,
  policyVersions,
  proposals,
  shopActions,
} from "@/db/schema";
import { most } from "@/gate/bounds";
import { atVolume } from "@/gate/gate";
import { type Action, overDefaults, valuesOf } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { actionNouns, money, plural } from "@/lib/format";
import { Proposal } from "@/shop/actions";
import { bookOf, newestVersions } from "@/shop/book";
import { builtIn, type Days } from "@/shop/policy";
import { currencyOf, storeOf } from "@/shop/store";
import {
  type Answer,
  allAnswers,
  countsFor,
  holds,
  inForce,
  matches,
  mayAllow,
  otherDays,
  overlaps,
  REVIEW_DAYS,
  stopReasons,
  stops,
  type Versions,
  versionsOf,
  When,
} from "./answers";
import { latestVersion } from "./queries";
import {
  type Coded,
  draftOrder,
  isCoded,
  type Kind,
  type OpenQuestion,
  type QuestionFacts,
} from "./questions";

export const AnswerDraft = z.object({
  question: z.string().trim().min(1).max(300),
  ruling: z.string().trim().min(1).max(300),
  actions: z.array(Proposal.shape.action).min(1),
  when: When,
});
export type AnswerDraft = z.infer<typeof AnswerDraft>;
export type Offer = {
  kind: Kind;
  may: Action[];
  draft: AnswerDraft;
  facts: QuestionFacts;
};
/** What a person chose for the answers they were shown as overlapping. */
export const Settled = z.object({
  ids: z.array(z.string()),
  choice: z.enum(["replace", "different"]),
});
export type Settled = z.infer<typeof Settled>;
/** The state a person saw an answer in when they kept or edited it. */
export const Seen = z.object({
  stops: z
    .array(z.enum(stopReasons))
    .refine((all) => new Set(all).size === all.length),
  wrongAt: z.date().nullable(),
  /** The newest policy then: two changes of it in a row give the same reason. */
  newestPolicy: z.int(),
});
export type Seen = z.infer<typeof Seen>;
/** What a draft is for: a decision to save from, or an answer to edit. */
export type Source = { askId: string } | { answerId: string };
/** A first save, or an edit of an answer in the state the person saw. */
export type From = { askId: string } | { answerId: string; seen: Seen };
export type Refused = {
  ok: false;
  why: "refused";
  problem: string;
  /** It is not in the state the person saw, so show them the one it is in. */
  changed?: true;
  /** The version made from it that can still be used. */
  newest?: string;
};
/** Set on what new cases do not use yet, because the policy changed since its case. */
export type NotForNew = {
  /** Whether it counts for sample cases, beside those opened under its case's policy. */
  samples: boolean;
  /** Another answer does count for some of them, so nobody can confirm this one. */
  otherCounts: boolean;
  /** Why nobody can confirm it for new cases. Null when a person can. */
  otherDays: string | null;
};
/** Set when an answer in the way counts for new cases and the one to save does not. */
type EndsForNew = { endsForNew?: true };
export type SaveResult =
  | {
      ok: true;
      id: string;
      notForNew?: NotForNew;
      /** The next sample case should close on it, and none has on any yet. */
      closesNext?: boolean;
    }
  | ({ ok: false; why: "overlap"; with: Answer[] } & EndsForNew)
  | Refused;

const refused = (problem: string): Refused => ({
  ok: false,
  why: "refused",
  problem,
});

/**
 * Refuses when an answer is not in the state the person saw, down to every
 * reason it stopped. Keeping it and editing it both put it back in force, so
 * never past a reason they have not seen, nor under a policy they have not.
 */
function changedSince(
  answer: Answer,
  seen: Seen,
  now: Date,
  newest: number,
  before: string,
): Refused | null {
  const sameMark = answer.wrongAt?.getTime() === seen.wrongAt?.getTime();
  const samePolicy = newest === seen.newestPolicy;
  if (
    sameMark &&
    samePolicy &&
    String(stops(answer, now, newest)) === String(seen.stops)
  )
    return null;
  let what = "This answer changed since you opened it. Look at it";
  if (answer.wrongAt && !sameMark)
    what = "This answer was just marked wrong. Look at it";
  else if (!samePolicy)
    what = "The policy changed since you opened this page. Look at this answer";
  return { ...refused(`${what} again before you ${before}.`), changed: true };
}

/** The versions an answer counts for once it is kept or edited under this one. */
const andFor = (a: Versions, version: number): Versions => ({
  policyVersion: version,
  earlierVersions: versionsOf(a).filter((v) => v !== version),
});

/**
 * The versions an answer counts for once a person keeps or edits it: the ones
 * it had, and the newest. Refused when it is not as they saw it, or when the
 * newest gives other days than it is about.
 */
async function carriedOver(
  tx: Tx,
  answer: Answer,
  seen: Seen,
  now: Date,
  before: string,
): Promise<Versions | Refused> {
  const { policyVersion: newest } = await newestVersions(tx);
  const changed = changedSince(answer, seen, now, newest, before);
  if (changed) return changed;
  const outdated = await otherDays(tx, answer, newest);
  return outdated ? refused(outdated) : andFor(answer, newest);
}

const unset: When = {
  daysSinceDeliveryAtMost: null,
  daysSinceOrderAtMost: null,
  daysLateAtLeast: null,
  category: null,
  orderStatus: null,
  intent: null,
};

/**
 * What a code kind's answer starts as: its question, its yes, its no. In the
 * days the policy of its case gives to report damage.
 */
export const coded = ({
  reportDays,
}: Days): Record<
  Coded,
  { question: string; yes: string; no: string; when: Partial<When> }
> => {
  const days = plural(reportDays, "day");
  return {
    late_parcel: {
      question: `The parcel came late, and the damage was reported more than ${days} after the order.`,
      yes: `Count the ${days} from delivery, not from the order.`,
      no: `Keep to ${days} from the order, even when the parcel came late.`,
      when: { daysLateAtLeast: 1, daysSinceDeliveryAtMost: reportDays },
    },
    final_sale_damage: {
      question: "A final-sale item came damaged or wrong.",
      yes: "Refund or replace it like any other item.",
      no: "Final sale stays final, even when the item came damaged or wrong.",
      when: { daysSinceOrderAtMost: reportDays },
    },
  };
};

function prefill(
  { kind, what, facts }: OpenQuestion,
  action: Action,
  days: Days,
): AnswerDraft {
  const actions = [action];
  if (isCoded(kind)) {
    const { question, yes, no, when } = coded(days)[kind];
    const ruling = action === "reply_only" ? no : yes;
    return { question, ruling, actions, when: { ...unset, ...when } };
  }
  // The person writes the ruling.
  return {
    question: what.slice(0, 300),
    ruling: "",
    actions,
    when: {
      ...unset,
      intent: facts.intent,
      orderStatus: facts.orderStatus as When["orderStatus"],
    },
  };
}

/** What is on an approved ask: an answer to save, or why a limit left none. */
export type After = { offer: Offer } | { atLimit: string };

/** The answer a person is asked to save after approving or changing, if any. */
export async function offerFor(tx: Tx, askId: string): Promise<Offer | null> {
  const after = await afterApproval(tx, askId);
  return after && "offer" in after ? after.offer : null;
}

/**
 * What approving or changing an ask leads to, if anything. A page that looks
 * every few seconds asks this each time, so one query reads all it can.
 */
export async function afterApproval(
  tx: Tx,
  askId: string,
): Promise<After | null> {
  const drafted = alias(proposals, "drafted");
  const [ask] = await tx
    .select({
      caseId: asks.caseId,
      rule: asks.rule,
      open: asks.open,
      action: proposals.action,
      order: proposals.orderNumber,
      lines: proposals.lines,
      drafted: {
        action: drafted.action,
        orderNumber: drafted.orderNumber,
        lines: drafted.lines,
        amountCents: drafted.amountCents,
        author: drafted.author,
        caseId: drafted.caseId,
      },
      goesOut: proposals.amountCents,
      customerId: cases.customerId,
      policyVersion: cases.policyVersion,
      // None for the built-in version.
      days: policyVersions.days,
      outcome: sql<unknown>`(select ${caseEvents.data} from ${caseEvents} where ${caseEvents.caseId} = ${asks.caseId} and ${caseEvents.kind} = 'outcome' order by ${caseEvents.seq} desc limit 1)`,
      limits: sql<unknown>`(select ${limits.values} from ${limits} order by ${limits.version} desc limit 1)`,
      undone: sql<boolean>`exists (select from ${caseEvents} where ${caseEvents.caseId} = ${asks.caseId} and ${caseEvents.kind} = 'undo' and ${caseEvents.data}->>'askId' = ${asks.id})`,
      // One action per case, so it is the one approved here.
      carriedOut: sql<boolean>`exists (select from ${shopActions} where ${shopActions.caseId} = ${asks.caseId})`,
    })
    .from(asks)
    .innerJoin(
      cases,
      and(eq(cases.workspaceId, asks.workspaceId), eq(cases.id, asks.caseId)),
    )
    .leftJoin(
      policyVersions,
      and(
        eq(policyVersions.workspaceId, cases.workspaceId),
        eq(policyVersions.version, cases.policyVersion),
      ),
    )
    .innerJoin(
      decisions,
      and(
        eq(decisions.workspaceId, asks.workspaceId),
        eq(decisions.askId, asks.id),
        inArray(decisions.choice, ["approve", "change"]),
      ),
    )
    .innerJoin(
      proposals,
      and(
        eq(proposals.workspaceId, decisions.workspaceId),
        eq(proposals.id, decisions.proposalId),
      ),
    )
    .innerJoin(
      drafted,
      and(
        eq(drafted.workspaceId, asks.workspaceId),
        eq(drafted.id, asks.proposalId),
      ),
    )
    .where(eq(asks.id, askId));
  const [question, ...others] = ask?.open ?? [];
  const limited = ask?.rule === "over_limit" || ask?.rule === "always_ask";
  if (
    !question ||
    others.length ||
    ask.undone ||
    !question.known ||
    (question.kind !== ask.rule && !limited) ||
    !mayAllow[question.kind].includes(ask.action)
  )
    return null;
  // Nobody drafted this one, so there is no question of ours they settled.
  if (await byHand(tx, ask.drafted)) return null;
  // The facts are those of the order the draft was about, and of no other.
  const crew = signalsIn(ask.outcome);
  if (ask.order !== null && ask.order !== draftOrder(ask.drafted, crew))
    return null;
  // Nor of other lines of it. A reply has none.
  const ids = (lines: Proposal["lines"]) =>
    String([...new Set(lines.map((l) => l.lineId))].sort());
  if (
    ask.lines.length &&
    ask.drafted.lines.length &&
    ids(ask.lines) !== ids(ask.drafted.lines)
  )
    return null;
  const draft = prefill(question, ask.action, ask.days ?? builtIn.days);
  // Never offer what could not be saved.
  if (problemWith(question.kind, draft, question.facts)) return null;
  if (limited) {
    const once = await behindLimit(tx, { ...ask, question, crew });
    if (!once) return null;
    return {
      atLimit: `This one stopped at your limit, so there is no answer to save. The policy's own question comes up once ${once}.`,
    };
  }
  const [saved] = await tx
    .select({ id: answers.id })
    .from(answers)
    .where(eq(answers.fromAsk, askId))
    .limit(1);
  if (saved) return null;
  return {
    offer: {
      kind: question.kind,
      may: mayAllow[question.kind],
      draft,
      facts: question.facts,
    },
  };
}

/**
 * What has to be so for a draft like this one to come to its open question,
 * when a limit stopped it before that. Null when it never would, because the
 * gate would stop it for something else, or a saved answer settles it.
 */
async function behindLimit(
  tx: Tx,
  ask: {
    rule: string;
    /** What a person approved: the draft, or what they changed it to. */
    action: Action;
    goesOut: number | null;
    carriedOut: boolean;
    customerId: string | null;
    drafted: Pick<Proposal, "action" | "lines" | "amountCents">;
    question: OpenQuestion;
    crew: CrewSignals | null;
    limits: unknown;
    policyVersion: number;
  },
): Promise<string | null> {
  const { rule, drafted, question, crew } = ask;
  if (
    crew &&
    (crew.blocking.length ||
      crew.unread ||
      crew.steering !== null ||
      crew.checker !== null)
  )
    return null;
  const now = new Date();
  const saved = await inForce(tx, now, ask.policyVersion);
  if (saved.some((a) => matches(a, question))) return null;

  const limited = overDefaults(ask.limits);
  // What was approved here takes up room from that moment, not only once it has
  // gone out, or the sentence would go away with Undo. mayAllow leaves a reply,
  // which takes none, or an action that counts for the customer.
  const { customerActions90d, workspaceDailyCents } = limited.volume;
  const volume =
    ask.carriedOut || ask.action === "reply_only"
      ? limited.volume
      : {
          customerActions90d: customerActions90d - 1,
          // None for a replacement: it is written down without an amount.
          workspaceDailyCents: workspaceDailyCents - (ask.goesOut ?? 0),
        };
  const currency = await currencyOf(tx);
  const limits = { ...limited, volume };
  if (await atVolume(tx, limits, ask.customerId, now, currency)) return null;

  const { maxCents, alwaysAsk } = limited[drafted.action];
  const [value] = await valuesOf(tx, [drafted]);
  const once: string[] = [];
  if (rule === "over_limit" || (maxCents !== null && value > maxCents)) {
    if (value > most(currency).actionCents) return null;
    once.push(`the limit is ${money(value, currency)} or more`);
  }
  if (rule === "always_ask" || alwaysAsk)
    once.push(
      `you no longer ask to see ${drafted.action === "store_credit" ? "all store credit" : `every ${actionNouns[drafted.action]}`}`,
    );
  return once.join(" and ");
}

/**
 * Held to the end of the transaction by everything that puts an answer in force
 * or stops it, so no two of them act on the same answers at once.
 */
const lockAnswers = (tx: Tx) =>
  tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('answers:' || current_setting('app.workspace_id', true)))`,
  );

/**
 * The lock undoDecision takes, so it lands wholly before or after a save.
 * Taken before the answers lock: a case may stay locked a while, and nothing
 * else in the workspace should wait on it.
 */
const lockCase = (tx: Tx, caseId: string) =>
  tx
    .select({ id: cases.id })
    .from(cases)
    .where(eq(cases.id, caseId))
    .for("no key update");

async function answerById(tx: Tx, id: string): Promise<Answer | undefined> {
  const [found] = await tx.select().from(answers).where(eq(answers.id, id));
  return found;
}

/** The answers that could meet the same case, in force under one of these versions. */
async function colliding(
  tx: Tx,
  a: Pick<Answer, "kind" | "when">,
  versions: number[],
  now: Date,
  except: string | null,
): Promise<Answer[]> {
  const saved = await allAnswers(tx);
  return saved.filter(
    (s) =>
      s.id !== except &&
      overlaps(s, a) &&
      versions.some((v) => !stops(s, now, v).length),
  );
}

/** Whether new cases lose an answer when these are replaced by one for `versions`. */
async function endsForNew(
  tx: Tx,
  found: Answer[],
  versions: Versions,
  now: Date,
): Promise<EndsForNew> {
  const { policyVersion: newest } = await newestVersions(tx);
  return !countsFor(versions, newest) &&
    found.some((a) => !stops(a, now, newest).length)
    ? { endsForNew: true }
    : {};
}

/** A new answer counts for the version of the case it comes from. */
async function givenUnder(tx: Tx, caseId: string): Promise<Versions> {
  const { policyVersion } = await bookOf(tx, caseId);
  return { policyVersion, earlierVersions: [] };
}

/** The case an answer comes from. It never changes, so no lock is needed yet. */
async function caseOf(tx: Tx, from: Source): Promise<string | undefined> {
  if ("answerId" in from)
    return (await answerById(tx, from.answerId))?.fromCase;
  const [ask] = await tx
    .select({ caseId: asks.caseId })
    .from(asks)
    .where(eq(asks.id, from.askId));
  return ask?.caseId;
}

/** What an answer is saved from: a person's decision, or the answer it edits. */
async function sourceOf(tx: Tx, from: From, caseId: string, now: Date) {
  if ("askId" in from) {
    const offer = await offerFor(tx, from.askId);
    if (!offer) return refused("No answer can be saved from this ask.");
    return {
      // Nothing is offered for a kind that cannot be saved.
      kind: offer.kind as Answer["kind"],
      question: offer.draft.question,
      facts: offer.facts,
      versions: await givenUnder(tx, caseId),
      caseId,
      askId: from.askId,
      replaces: null,
    };
  }
  const old = await answerById(tx, from.answerId);
  if (!old) return "not_found";
  if (old.retiredAt)
    return refused("This answer was retired, so it cannot be edited.");
  const versions = await carriedOver(tx, old, from.seen, now, "save your edit");
  if ("problem" in versions) return versions;
  const [ask] = await tx
    .select({ open: asks.open })
    .from(asks)
    .where(eq(asks.id, old.fromAsk));
  const facts = ask.open?.find((q) => q.kind === old.kind)?.facts;
  if (!facts)
    return refused(
      "The case this came from kept no facts, so it cannot be edited.",
    );
  return {
    kind: old.kind,
    question: old.question,
    facts,
    versions,
    caseId,
    askId: old.fromAsk,
    replaces: old.id,
  };
}

/** Why a draft of this kind may not be saved from a case with these facts. */
function problemWith(
  kind: Kind,
  { actions, when }: AnswerDraft,
  facts: QuestionFacts,
): string | null {
  if (actions.some((a) => !mayAllow[kind].includes(a)))
    return isCoded(kind)
      ? "A saved answer can only allow a refund, a replacement or a reply."
      : "This can only be saved as a reply.";
  if (actions.length > 1 && actions.includes("reply_only"))
    return "A reply cannot be saved together with another action.";
  // Without it a reader's question would be answered for any request.
  if (!isCoded(kind) && when.intent === null)
    return "Say what the customer wants, so this is not used for other requests.";
  if (!holds(when, facts))
    return "The case this came from does not meet these conditions.";
  return null;
}

const reviewFrom = (now: Date) => new Date(+now + REVIEW_DAYS * 86_400_000);

export async function saveAnswer(
  tx: Tx,
  member: Member,
  from: From,
  draft: AnswerDraft,
  now: Date,
  settled?: Settled,
): Promise<SaveResult | "forbidden" | "not_found"> {
  if (!hasRole(member.role, "approver")) return "forbidden";
  const sourceCase = await caseOf(tx, from);
  if (!sourceCase) return "not_found";
  await lockCase(tx, sourceCase);
  await lockAnswers(tx);
  // Every version counts. Under the lock, so two saves cannot both be the last.
  if (member.guest && (await tx.$count(answers)) >= guestLimits.answers)
    return refused(
      `A guest shop keeps ${guestLimits.answers} answers, and this one has them.`,
    );
  // Read under both locks: only this decides.
  const source = await sourceOf(tx, from, sourceCase, now);
  if (source === "not_found" || "problem" in source) return source;
  const { kind, facts, versions, caseId, askId, replaces } = source;

  const parsed = AnswerDraft.safeParse(draft);
  if (!parsed.success)
    return refused(
      "Give a question and an answer of up to 300 characters, and tick at least one action.",
    );
  const { question, ruling, when } = parsed.data;
  const actions = [...new Set(parsed.data.actions)];
  // Code asks it, so other words would say what the answer does not cover.
  if (isCoded(kind) && question !== source.question)
    return refused("The words of this question cannot be changed.");
  const problem = problemWith(kind, { ...parsed.data, actions }, facts);
  if (problem) return refused(problem);

  const found = await colliding(
    tx,
    { kind, when },
    versionsOf(versions),
    now,
    replaces,
  );
  const said = Settled.optional().safeParse(settled);
  const seen = new Set(said.data?.ids);
  if (
    !said.success ||
    found.length !== seen.size ||
    !found.every((a) => seen.has(a.id))
  )
    return {
      ok: false,
      why: "overlap",
      with: found,
      ...(await endsForNew(tx, found, versions, now)),
    };
  const choice = said.data?.choice;
  if (found.length && choice === "different" && isCoded(kind))
    return refused(
      "Replace the other answer, or give the two different product types.",
    );

  const retiring = choice === "replace" ? found.map((a) => a.id) : [];
  if (replaces) retiring.push(replaces);
  if (retiring.length)
    await tx
      .update(answers)
      .set({ retiredAt: now, retiredBy: member.userId })
      .where(inArray(answers.id, retiring));
  const [made] = await tx
    .insert(answers)
    .values({
      workspaceId: sql`current_setting('app.workspace_id', true)`,
      kind,
      question,
      ruling,
      actions,
      when,
      fromAsk: askId,
      fromCase: caseId,
      decidedBy: member.userId,
      ...versions,
      reviewOn: reviewFrom(now),
      replaces,
      createdAt: now,
    })
    .returning();
  const { policyVersion: newest } = await newestVersions(tx);
  if (countsFor(made, newest)) return { ok: true, id: made.id };
  return {
    ok: true,
    id: made.id,
    notForNew: {
      samples:
        countsFor(made, builtIn.policyVersion) && (await storeOf(tx)) === null,
      otherCounts:
        (await colliding(tx, made, [newest], now, made.id)).length > 0,
      otherDays: await otherDays(tx, made, newest),
    },
  };
}

/** The kind of an answer made from this, and the versions it would count for. */
async function madeFrom(
  tx: Tx,
  from: Source,
): Promise<(Pick<Answer, "kind"> & Versions) | null> {
  if ("answerId" in from) {
    const old = await answerById(tx, from.answerId);
    if (!old) return null;
    const { policyVersion } = await newestVersions(tx);
    return { kind: old.kind, ...andFor(old, policyVersion) };
  }
  const offer = await offerFor(tx, from.askId);
  const caseId = await caseOf(tx, from);
  if (!offer || !caseId) return null;
  const kind = offer.kind as Answer["kind"];
  return { kind, ...(await givenUnder(tx, caseId)) };
}

/** What a draft would have covered among recent cases, and what it collides with. */
export async function preview(
  tx: Tx,
  from: Source,
  draft: AnswerDraft,
): Promise<
  {
    of: number;
    matches: { caseId: string; subject: string }[];
    overlaps: Answer[];
  } & EndsForNew
> {
  // ponytail: the newest 200 cases, checked in code; a query once that is too few.
  const recent = await tx
    .select({
      caseId: cases.id,
      subject: cases.subject,
      policyVersion: cases.policyVersion,
    })
    .from(cases)
    .orderBy(desc(cases.createdAt))
    .limit(200);
  const none = { of: recent.length, matches: [], overlaps: [] };
  const made = await madeFrom(tx, from);
  if (!made) return none;
  const answer = { ...made, when: draft.when };

  const ids = recent.map((c) => c.caseId);
  const asked = await tx
    .select({ caseId: asks.caseId, open: asks.open })
    .from(asks)
    .where(inArray(asks.caseId, ids));
  const used = await tx
    .select({ caseId: answerUses.caseId, facts: answerUses.facts })
    .from(answerUses)
    .innerJoin(
      answers,
      and(
        eq(answers.workspaceId, answerUses.workspaceId),
        eq(answers.id, answerUses.answerId),
        eq(answers.kind, answer.kind),
      ),
    )
    .where(inArray(answerUses.caseId, ids));
  const met = new Set([
    ...asked
      .filter((a) => a.open?.some((q) => matches(answer, q)))
      .map((a) => a.caseId),
    ...used.filter((u) => holds(draft.when, u.facts)).map((u) => u.caseId),
  ]);
  const now = new Date();
  const overlaps = await colliding(
    tx,
    answer,
    versionsOf(answer),
    now,
    "answerId" in from ? from.answerId : null,
  );
  return {
    of: recent.length,
    matches: recent
      .filter((c) => met.has(c.caseId) && countsFor(answer, c.policyVersion))
      .map(({ caseId, subject }) => ({ caseId, subject })),
    overlaps,
    ...(await endsForNew(tx, overlaps, answer, now)),
  };
}

/**
 * Says an answer still holds: under today's policy, for another 180 days. Only
 * in the state the person saw it in: any other they have not looked at.
 */
export async function confirmAnswer(
  tx: Tx,
  member: Member,
  id: string,
  seen: Seen,
  now: Date,
): Promise<SaveResult | "forbidden" | "not_found"> {
  if (!hasRole(member.role, "approver")) return "forbidden";
  const before = await answerById(tx, id);
  if (!before) return "not_found";
  await lockCase(tx, before.fromCase);
  await lockAnswers(tx);
  // Read under both locks: only this decides.
  const answer = await answerById(tx, id);
  if (!answer) return "not_found";
  if (answer.retiredAt)
    return refused("This answer was retired, so it cannot be confirmed.");
  const versions = await carriedOver(tx, answer, seen, now, "confirm it");
  if ("problem" in versions) return versions;
  // Where it is in force already, a person has allowed what it stands beside.
  const gained = versionsOf(versions).filter(
    (v) => stops(answer, now, v).length,
  );
  const found = await colliding(tx, answer, gained, now, id);
  if (found.length) return { ok: false, why: "overlap", with: found };
  await tx
    .update(answers)
    .set({
      ...versions,
      reviewOn: reviewFrom(now),
      confirmedBy: member.userId,
      wrongAt: null,
      wrongBy: null,
      wrongCase: null,
    })
    .where(eq(answers.id, id));
  return { ok: true, id };
}

/** Says that nothing was done to a retired answer, and which version is left. */
async function alreadyRetired(tx: Tx, id: string): Promise<Refused> {
  const newest = await latestVersion(tx, id);
  if (!newest || newest.retiredAt)
    return refused(
      "Nothing was changed: this answer was already stopped, or replaced by another one.",
    );
  return {
    ...refused(
      "Nothing was changed: this answer was edited since you opened it.",
    ),
    newest: newest.id,
  };
}

export async function retireAnswer(
  tx: Tx,
  member: Member,
  id: string,
  now: Date,
): Promise<"ok" | "forbidden" | "not_found" | Refused> {
  if (!hasRole(member.role, "approver")) return "forbidden";
  await lockAnswers(tx);
  const answer = await answerById(tx, id);
  if (!answer) return "not_found";
  if (answer.retiredAt) return alreadyRetired(tx, id);
  await tx
    .update(answers)
    .set({ retiredAt: now, retiredBy: member.userId })
    .where(eq(answers.id, id));
  return "ok";
}

/** A person on a case that used the answer says it was wrong there. */
export async function markWrong(
  tx: Tx,
  member: Member,
  id: string,
  caseId: string,
  now: Date,
): Promise<"ok" | "forbidden" | "not_found" | Refused> {
  if (!hasRole(member.role, "approver")) return "forbidden";
  // Naming the case on the answer waits on its row, so lock it first here too.
  await lockCase(tx, caseId);
  await lockAnswers(tx);
  const [used] = await tx
    .select({ id: answerUses.answerId })
    .from(answerUses)
    .where(and(eq(answerUses.answerId, id), eq(answerUses.caseId, caseId)))
    .limit(1);
  if (!used) return "not_found";
  // Marking an old version would leave the one made from it in use.
  if ((await answerById(tx, id))?.retiredAt) return alreadyRetired(tx, id);
  await tx
    .update(answers)
    .set({ wrongAt: now, wrongBy: member.userId, wrongCase: caseId })
    .where(and(eq(answers.id, id), isNull(answers.wrongAt)));
  return "ok";
}

/** An undone approval marks wrong the answer saved from its ask. */
export async function stopAnswersFrom(
  tx: Tx,
  member: Member,
  askId: string,
  caseId: string,
): Promise<void> {
  await tx
    .update(answers)
    .set({ wrongAt: new Date(), wrongBy: member.userId, wrongCase: caseId })
    .where(
      and(
        eq(answers.fromAsk, askId),
        isNull(answers.retiredAt),
        isNull(answers.wrongAt),
      ),
    );
}
