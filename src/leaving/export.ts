import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { arrival } from "@/api/arrival";
import type { Member } from "@/auth/guard";
import { namesOf } from "@/auth/names";
import { plans } from "@/billing/plans";
import { standing } from "@/billing/subscription";
import { organization } from "@/db/auth-schema";
import { authDb, type Tx, withWorkspace } from "@/db/client";
import {
  answers,
  answerUses,
  asks,
  cases,
  decisions,
  executions,
  proposals,
  shopActions,
  shopOrders,
} from "@/db/schema";
import { limitVersions, startingLimits } from "@/gate/limits";
import { dropData } from "@/lib/log";
import { builtIn } from "@/shop/policy";
import { savedPolicies, startingPolicy } from "@/shop/policy-save";
import { currencyOf } from "@/shop/store";

/** How many cases are read at once. */
const PAGE = 100;
/** Who made what no person made. */
const itself = "Shepley";

/**
 * Everything a workspace holds, as the text of one JSON object in parts. Each
 * part is read when it is asked for, in a transaction of its own, so nothing is
 * held while a browser is slow. What a part shows is one moment: something done
 * while it is read is in it whole or not at all. It has no key, no session and
 * no turn of a model, and of the people here no address: only the customers'
 * own. Of its subscription it has the plan that holds, Razorpay's word for the
 * state and the end of the paid month, as last heard. Not its id, nor the link
 * to pay at.
 */
export async function* exportOf(
  member: Member,
  at: Date,
): AsyncGenerator<string> {
  const read = <T>(fn: (tx: Tx) => Promise<T>) =>
    withWorkspace(member.workspaceId, fn, {
      isolationLevel: "repeatable read",
      accessMode: "read only",
    });
  /** Each as the case page names them, but nobody by their address. */
  const naming = async (ids: (string | null | undefined)[]) => {
    const names = await namesOf(
      ids.filter((id) => typeof id === "string"),
      member,
      { address: false },
    );
    return (id: string | null) => (id === null ? null : names.get(id));
  };

  const [shop] = await authDb
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, member.workspaceId))
    .catch(dropData);
  if (!shop) throw new Error("no such workspace");
  const { holds, status, until } = await standing(member.workspaceId, at);
  const about = {
    exportedAt: at,
    workspace: shop.name,
    plan: { name: plans[holds].name, status, until },
  };
  yield `${JSON.stringify(about).slice(0, -1)},"cases":[`;

  let after: Place | null = null;
  do {
    const page: Page = await read((tx) => pageOf(tx, after));
    const by = await naming([
      ...page.proposals.map((p) => p.author),
      ...page.asks.map((a) => a.decidedBy),
    ]);
    const drafts = Map.groupBy(page.proposals, (p) => p.caseId);
    const asked = Map.groupBy(page.asks, (a) => a.caseId);
    const used = Map.groupBy(page.answersUsed, (u) => u.caseId);
    const done = new Map(page.done.map(({ caseId, ...d }) => [caseId, d]));
    const lines = page.cases.map(({ place: _, ...c }) =>
      JSON.stringify({
        ...c,
        proposals: (drafts.get(c.id) ?? []).map(
          ({ caseId: _, author, ...p }) => ({
            ...p,
            by: author === "crew" || author === "agent" ? itself : by(author),
          }),
        ),
        asks: (asked.get(c.id) ?? []).map(
          ({ caseId: _, decision, decidedBy, ...a }) => ({
            ...a,
            decision: decision && { ...decision, by: by(decidedBy) },
          }),
        ),
        answersUsed: (used.get(c.id) ?? []).map(({ caseId: _, ...u }) => u),
        done: done.get(c.id) ?? null,
      }),
    );
    // A line for each case, so that a person can find their way in it too.
    yield `${after && lines.length ? "," : ""}\n${lines.join(",\n")}`;
    after = page.cases.length < PAGE ? null : (page.cases.at(-1) as Row).place;
  } while (after);

  // After the cases, since no version and no answer is ever deleted: whatever a
  // case names is here, also when the case came in during the download.
  const saved = await read(async (tx) => ({
    currency: await currencyOf(tx),
    limits: (await limitVersions(tx)).reverse(),
    policies: (await savedPolicies(tx)).reverse(),
    answers: await tx
      .select()
      .from(answers)
      .orderBy(asc(answers.createdAt), asc(answers.id)),
  }));
  const by = await naming([
    ...[...saved.limits, ...saved.policies].map((v) => v.author),
    ...saved.answers.flatMap((a) => [
      a.decidedBy,
      a.confirmedBy,
      a.retiredBy,
      a.wrongBy,
    ]),
  ]);
  const settings = {
    /** What every amount in the file is in, each in hundredths. */
    currency: saved.currency,
    // With the built-in ones: a case names the versions it ran under.
    limits: [
      {
        version: builtIn.limitsVersion,
        limits: startingLimits(saved.currency),
        by: itself,
        createdAt: null,
      },
      ...saved.limits.map(({ author, ...v }) => ({ ...v, by: by(author) })),
    ],
    policies: [
      {
        version: startingPolicy.version,
        ...startingPolicy.policy,
        by: itself,
        createdAt: null,
      },
      ...saved.policies.map(({ version, policy, author, createdAt }) => ({
        version,
        ...policy,
        by: by(author),
        createdAt,
      })),
    ],
    answers: saved.answers.map(({ workspaceId: _, decidedBy, ...a }) => ({
      ...a,
      by: by(decidedBy),
      confirmedBy: by(a.confirmedBy),
      retiredBy: by(a.retiredBy),
      wrongBy: by(a.wrongBy),
    })),
  };
  yield `\n],${JSON.stringify(settings).slice(1)}\n`;
}

/**
 * The last case of a page. Its time is kept as the database writes it: a `Date`
 * is cut to the millisecond, and the next page would begin too early.
 */
type Place = { at: string; id: string };
type Page = Awaited<ReturnType<typeof pageOf>>;
type Row = Page["cases"][number];

/**
 * The next cases, oldest first, with what belongs to them.
 * ponytail: no index has this order, nor the case of a proposal, so each page
 * goes over the shop's rows once. Add them when a shop has tens of thousands.
 */
async function pageOf(tx: Tx, after: Place | null) {
  const found = await tx
    .select({
      place: {
        at: sql<string>`${cases.createdAt}::text`,
        id: cases.id,
      },
      id: cases.id,
      from: cases.fromEmail,
      subject: cases.subject,
      message: cases.message,
      createdAt: cases.createdAt,
      /** When what the customer wrote was deleted, and who they are. */
      blankedAt: cases.blankedAt,
      /**
       * The shop's own number for the ticket. Staff who type one give it none:
       * what is stored then is of the form, and says nothing to them.
       */
      idempotencyKey: sql<
        string | null
      >`case when ${arrival} = 'api' then ${cases.idempotencyKey} end`,
      state: cases.state,
      crewVersion: cases.agentVersion,
      policyVersion: cases.policyVersion,
      limitsVersion: cases.limitsVersion,
    })
    .from(cases)
    .where(
      after
        ? sql`(${cases.createdAt}, ${cases.id}) > (${after.at}::timestamptz, ${after.id})`
        : undefined,
    )
    .orderBy(asc(cases.createdAt), asc(cases.id))
    .limit(PAGE);
  const ids = found.map((c) => c.id);
  return {
    cases: found,
    // The shop's own record, never what was only proposed or approved.
    done: await tx
      .select({
        caseId: shopActions.caseId,
        action: shopActions.kind,
        orderNumber: shopOrders.number,
        amountCents: shopActions.amountCents,
        lines: shopActions.lines,
        createdAt: shopActions.createdAt,
      })
      .from(shopActions)
      .innerJoin(
        shopOrders,
        and(
          eq(shopOrders.workspaceId, shopActions.workspaceId),
          eq(shopOrders.id, shopActions.orderId),
        ),
      )
      .where(inArray(shopActions.caseId, ids)),
    /** The saved answers that let a proposal through. */
    answersUsed: await tx
      .select({
        caseId: answerUses.caseId,
        answerId: answerUses.answerId,
        proposalId: answerUses.proposalId,
      })
      .from(answerUses)
      .where(inArray(answerUses.caseId, ids))
      .orderBy(
        asc(answerUses.createdAt),
        asc(answerUses.proposalId),
        asc(answerUses.answerId),
      ),
    asks: await tx
      .select({
        caseId: asks.caseId,
        id: asks.id,
        proposalId: asks.proposalId,
        rule: asks.rule,
        question: asks.question,
        found: asks.found,
        wouldDo: asks.wouldDo,
        createdAt: asks.createdAt,
        decidedBy: decisions.userId,
        decision: {
          choice: decisions.choice,
          proposalId: decisions.proposalId,
          reason: decisions.reason,
          createdAt: decisions.createdAt,
        },
      })
      .from(asks)
      .leftJoin(
        decisions,
        and(
          eq(decisions.workspaceId, asks.workspaceId),
          eq(decisions.askId, asks.id),
        ),
      )
      .where(inArray(asks.caseId, ids))
      .orderBy(asc(asks.createdAt), asc(asks.id)),
    proposals: await tx
      .select({
        caseId: proposals.caseId,
        id: proposals.id,
        action: proposals.action,
        orderNumber: proposals.orderNumber,
        lines: proposals.lines,
        amountCents: proposals.amountCents,
        clauses: proposals.clauses,
        reply: proposals.reply,
        author: proposals.author,
        createdAt: proposals.createdAt,
        /** What came of carrying it out. Null when that was never begun. */
        outcome: executions.state,
      })
      .from(proposals)
      .leftJoin(
        executions,
        and(
          eq(executions.workspaceId, proposals.workspaceId),
          eq(executions.proposalId, proposals.id),
        ),
      )
      .where(inArray(proposals.caseId, ids))
      .orderBy(asc(proposals.createdAt), asc(proposals.id)),
  };
}
