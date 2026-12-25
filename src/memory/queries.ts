import { and, asc, desc, eq, inArray, notExists } from "drizzle-orm";
import type { Tx } from "@/db/client";
import {
  answers,
  answerUses,
  asks,
  cases,
  decisions,
  executions,
} from "@/db/schema";
import { newestVersions } from "@/shop/book";
import { type Answer, mayAllow, otherDays, type Stop, stops } from "./answers";
import type { Offer } from "./save";

/** A case an answer was used on. */
export type UsedCase = {
  caseId: string;
  subject: string;
  at: Date;
  state: (typeof cases.$inferSelect)["state"];
};

/**
 * Where these answers were used, newest first. A use is recorded before the
 * action goes out and the action can still be stopped, so only those that went
 * out count, or that may have: a case in doubt is one a person must look at.
 * Nor does one count whose draft a person then approved: their word carried it.
 */
async function carriedOut(
  tx: Tx,
  which?: { answerId: string } | { caseId: string },
) {
  // ponytail: every use there is; a count and a page once an answer has thousands.
  return tx
    .select({
      answerId: answerUses.answerId,
      caseId: answerUses.caseId,
      subject: cases.subject,
      at: answerUses.createdAt,
      state: cases.state,
    })
    .from(answerUses)
    .innerJoin(
      executions,
      and(
        eq(executions.workspaceId, answerUses.workspaceId),
        eq(executions.proposalId, answerUses.proposalId),
        inArray(executions.state, ["done", "in_doubt"]),
      ),
    )
    .innerJoin(
      cases,
      and(
        eq(cases.workspaceId, answerUses.workspaceId),
        eq(cases.id, answerUses.caseId),
      ),
    )
    .where(
      and(
        notExists(
          tx
            .select({ askId: decisions.askId })
            .from(decisions)
            .where(
              and(
                eq(decisions.workspaceId, answerUses.workspaceId),
                eq(decisions.proposalId, answerUses.proposalId),
                inArray(decisions.choice, ["approve", "change"]),
              ),
            ),
        ),
        which &&
          ("answerId" in which
            ? eq(answerUses.answerId, which.answerId)
            : eq(answerUses.caseId, which.caseId)),
      ),
    )
    .orderBy(desc(answerUses.createdAt), asc(answerUses.caseId));
}

/** Whether a case has closed on a saved answer, so that people here have seen it work. */
export async function everUsed(tx: Tx): Promise<boolean> {
  const [used] = await tx
    .select({ caseId: answerUses.caseId })
    .from(answerUses)
    .innerJoin(
      cases,
      and(
        eq(cases.workspaceId, answerUses.workspaceId),
        eq(cases.id, answerUses.caseId),
        eq(cases.state, "closed"),
      ),
    )
    .limit(1);
  return Boolean(used);
}

/** Answers, each with the subject of the case it was marked wrong on. */
const withMark = (tx: Tx) =>
  tx
    .select({ answer: answers, wrongOn: cases.subject })
    .from(answers)
    .leftJoin(
      cases,
      and(
        eq(cases.workspaceId, answers.workspaceId),
        eq(cases.id, answers.wrongCase),
      ),
    );

export type Listed = Answer & {
  /** Every reason it does not apply to a new case. */
  stops: Stop[];
  /** The newest version of the policy, which those reasons are for. */
  newestPolicy: number;
  /** What to say when it is about other days than the policy now gives. */
  otherDays: string | null;
  uses: number;
  /** The last ten of them. */
  recent: UsedCase[];
  wrongOn: string | null;
};
/** Every saved answer, newest first. */
export async function listAnswers(tx: Tx, now: Date): Promise<Listed[]> {
  const found = await withMark(tx).orderBy(
    desc(answers.createdAt),
    asc(answers.id),
  );
  const uses = Map.groupBy(await carriedOut(tx), (u) => u.answerId);
  const { policyVersion: newestPolicy } = await newestVersions(tx);
  const listed: Listed[] = [];
  for (const { answer: a, wrongOn } of found) {
    const mine = uses.get(a.id) ?? [];
    listed.push({
      ...a,
      wrongOn,
      stops: stops(a, now, newestPolicy),
      newestPolicy,
      otherDays: await otherDays(tx, a, newestPolicy),
      uses: mine.length,
      recent: mine.slice(0, 10).map(({ answerId: _, ...u }) => u),
    });
  }
  return listed;
}

/** The last version an answer was edited into, or null when it never was. */
export async function latestVersion(
  tx: Tx,
  id: string,
): Promise<Answer | null> {
  let last: Answer | null = null;
  // Only a version in use can be edited, so each has at most one after it.
  for (let at = id; ; at = last.id) {
    const [next]: Answer[] = await tx
      .select()
      .from(answers)
      .where(eq(answers.replaces, at));
    if (!next) return last;
    last = next;
  }
}

export async function answerDetail(tx: Tx, id: string, now: Date) {
  if (!/^[\w-]{1,80}$/.test(id)) return null;
  const [found] = await withMark(tx).where(eq(answers.id, id));
  if (!found) return null;
  const uses = await carriedOut(tx, { answerId: id });
  const { policyVersion: newestPolicy } = await newestVersions(tx);
  return {
    ...found,
    stops: stops(found.answer, now, newestPolicy),
    newestPolicy,
    otherDays: await otherDays(tx, found.answer, newestPolicy),
    uses: uses.map(({ answerId: _, ...u }): UsedCase => u),
    replacedBy: (await latestVersion(tx, id))?.id ?? null,
  };
}

/** The answers a case was closed on, in the words they had then. */
export async function usedOn(
  tx: Tx,
  caseId: string,
): Promise<{ answer: Answer; at: Date }[]> {
  const uses = await carriedOut(tx, { caseId });
  if (!uses.length) return [];
  const found = await tx
    .select()
    .from(answers)
    .where(
      inArray(
        answers.id,
        uses.map((u) => u.answerId),
      ),
    );
  return uses.flatMap(({ answerId, at }) => {
    const answer = found.find((a) => a.id === answerId);
    return answer ? [{ answer, at }] : [];
  });
}

/** What the form starts from to edit an answer, or null when it cannot be edited. */
export async function editOf(tx: Tx, answer: Answer): Promise<Offer | null> {
  if (answer.retiredAt) return null;
  const [ask] = await tx
    .select({ open: asks.open })
    .from(asks)
    .where(eq(asks.id, answer.fromAsk));
  const facts = ask?.open?.find((q) => q.kind === answer.kind)?.facts;
  if (!facts) return null;
  const { kind, question, ruling, actions, when } = answer;
  return {
    kind,
    may: mayAllow[kind],
    draft: { question, ruling, actions, when },
    facts,
  };
}
