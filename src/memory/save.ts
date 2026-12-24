import { and, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { wasUndone } from "@/agent/cases";
import type { Member } from "@/auth/guard";
import { hasRole } from "@/auth/roles";
import { crewSignals } from "@/crew/run";
import type { Tx } from "@/db/client";
import {
  answers,
  answerUses,
  asks,
  cases,
  decisions,
  proposals,
} from "@/db/schema";
import type { Action } from "@/gate/limits";
import { guestLimits } from "@/guest/limits";
import { Proposal } from "@/shop/actions";
import { builtIn } from "@/shop/policy";
import {
  type Answer,
  holds,
  inForce,
  matches,
  mayAllow,
  overlaps,
  REVIEW_DAYS,
  type Standing,
  standing,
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
  standing: z.enum([
    "active",
    "retired",
    "wrong",
    "policy_changed",
    "review_due",
  ] satisfies Standing[]),
  wrongAt: z.date().nullable(),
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
export type SaveResult =
  | { ok: true; id: string }
  | { ok: false; why: "overlap"; with: Answer[] }
  | Refused;

const refused = (problem: string): Refused => ({
  ok: false,
  why: "refused",
  problem,
});

/**
 * Refuses when an answer is not in the state the person saw. Keeping it and
 * editing it both clear a wrong mark, so never one they have not seen.
 */
function changedSince(
  answer: Answer,
  seen: Seen,
  now: Date,
  before: string,
): Refused | null {
  const sameMark = answer.wrongAt?.getTime() === seen.wrongAt?.getTime();
  if (sameMark && standing(answer, now) === seen.standing) return null;
  const what =
    answer.wrongAt && !sameMark
      ? "was just marked wrong"
      : "changed since you opened it";
  return {
    ...refused(`This answer ${what}. Look at it again before you ${before}.`),
    changed: true,
  };
}

const unset: When = {
  daysSinceDeliveryAtMost: null,
  daysSinceOrderAtMost: null,
  daysLateAtLeast: null,
  category: null,
  orderStatus: null,
  intent: null,
};

/** What a code kind's answer starts as: its question, its yes, its no. */
const coded: Record<
  Coded,
  { question: string; yes: string; no: string; when: Partial<When> }
> = {
  late_parcel: {
    question:
      "The parcel came late, and the damage was reported more than 30 days after the order.",
    yes: "Count the 30 days from delivery, not from the order.",
    no: "Keep to 30 days from the order, even when the parcel came late.",
    when: { daysLateAtLeast: 1, daysSinceDeliveryAtMost: 30 },
  },
  final_sale_damage: {
    question: "A final-sale item came damaged or wrong.",
    yes: "Refund or replace it like any other item.",
    no: "Final sale stays final, even when the item came damaged or wrong.",
    when: { daysSinceOrderAtMost: 30 },
  },
};

function prefill(
  { kind, what, facts }: OpenQuestion,
  action: Action,
): AnswerDraft {
  const actions = [action];
  if (isCoded(kind)) {
    const { question, yes, no, when } = coded[kind];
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

/** The answer a person is asked to save after approving or changing, if any. */
export async function offerFor(tx: Tx, askId: string): Promise<Offer | null> {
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
      },
    })
    .from(asks)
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
  if (
    !question ||
    others.length ||
    !question.known ||
    question.kind !== ask.rule ||
    !mayAllow[question.kind].includes(ask.action)
  )
    return null;
  if (await wasUndone(tx, ask.caseId, askId)) return null;
  const [saved] = await tx
    .select({ id: answers.id })
    .from(answers)
    .where(eq(answers.fromAsk, askId))
    .limit(1);
  if (saved) return null;
  // The facts are those of the order the draft was about, and of no other.
  if (
    ask.order !== null &&
    ask.order !== draftOrder(ask.drafted, await crewSignals(tx, ask.caseId))
  )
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
  const draft = prefill(question, ask.action);
  // Never offer what could not be saved.
  if (problemWith(question.kind, draft, question.facts)) return null;
  return {
    kind: question.kind,
    may: mayAllow[question.kind],
    draft,
    facts: question.facts,
  };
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

/** The answers in force that could meet the same case. */
async function colliding(
  tx: Tx,
  a: Pick<Answer, "kind" | "when">,
  now: Date,
  except: string | null,
): Promise<Answer[]> {
  const saved = await inForce(tx, now);
  return saved.filter((s) => s.id !== except && overlaps(s, a));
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
      caseId,
      askId: from.askId,
      replaces: null,
    };
  }
  const old = await answerById(tx, from.answerId);
  if (!old) return "not_found";
  if (old.retiredAt)
    return refused("This answer was retired, so it cannot be edited.");
  const changed = changedSince(old, from.seen, now, "save your edit");
  if (changed) return changed;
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
  const { kind, facts, caseId, askId, replaces } = source;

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

  const found = await colliding(tx, { kind, when }, now, replaces);
  const said = Settled.optional().safeParse(settled);
  const seen = new Set(said.data?.ids);
  if (
    !said.success ||
    found.length !== seen.size ||
    !found.every((a) => seen.has(a.id))
  )
    return { ok: false, why: "overlap", with: found };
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
  const [{ id }] = await tx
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
      policyVersion: builtIn.policyVersion,
      reviewOn: reviewFrom(now),
      replaces,
      createdAt: now,
    })
    .returning({ id: answers.id });
  return { ok: true, id };
}

/** What a draft would have covered among recent cases, and what it collides with. */
export async function preview(
  tx: Tx,
  from: Source,
  draft: AnswerDraft,
): Promise<{
  of: number;
  matches: { caseId: string; subject: string }[];
  overlaps: Answer[];
}> {
  // ponytail: the newest 200 cases, checked in code; a query once that is too few.
  const recent = await tx
    .select({ caseId: cases.id, subject: cases.subject })
    .from(cases)
    .orderBy(desc(cases.createdAt))
    .limit(200);
  const none = { of: recent.length, matches: [], overlaps: [] };
  const kind =
    "askId" in from
      ? (await offerFor(tx, from.askId))?.kind
      : (await answerById(tx, from.answerId))?.kind;
  if (!kind) return none;
  const answer = { kind: kind as Answer["kind"], when: draft.when };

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
  return {
    of: recent.length,
    matches: recent.filter((c) => met.has(c.caseId)),
    overlaps: await colliding(
      tx,
      answer,
      new Date(),
      "answerId" in from ? from.answerId : null,
    ),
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
  const changed = changedSince(answer, seen, now, "confirm it");
  if (changed) return changed;
  const found = await colliding(tx, answer, now, id);
  if (found.length) return { ok: false, why: "overlap", with: found };
  await tx
    .update(answers)
    .set({
      policyVersion: builtIn.policyVersion,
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
