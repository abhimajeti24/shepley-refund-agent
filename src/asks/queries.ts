import { and, asc, eq, gt, isNull, sql } from "drizzle-orm";
import type { Tx } from "@/db/client";
import { asks, cases, decisions, proposals, shopCustomers } from "@/db/schema";
import { bookOf } from "@/shop/book";
import { getOrder } from "@/shop/queries";
import { citedWords } from "./words";

/** No newer question about the same case: an older one was put again. */
const newest = sql`not exists (select 1 from asks later where later.case_id = ${asks.caseId} and later.created_at > ${asks.createdAt})`;

/** What waits on a person: unanswered, on a waiting case, in its newest form. Oldest first. */
export async function openAsks(tx: Tx) {
  return tx
    .select({
      id: asks.id,
      question: asks.question,
      createdAt: asks.createdAt,
      customer: sql<string>`coalesce(${shopCustomers.name}, ${cases.fromEmail})`,
    })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .leftJoin(decisions, eq(decisions.askId, asks.id))
    .where(and(eq(cases.state, "waiting"), isNull(decisions.askId), newest))
    .orderBy(asc(asks.createdAt), asc(asks.id));
}
export type OpenAsk = Awaited<ReturnType<typeof openAsks>>[number];

/** Whether this shop has ever stopped to ask, which tells first run from empty. */
export async function everAsked(tx: Tx): Promise<boolean> {
  const [any] = await tx.select({ id: asks.id }).from(asks).limit(1);
  return Boolean(any);
}

/** One ask with what a person needs to answer it. */
export async function askDetail(tx: Tx, askId: string) {
  if (!/^[\w-]{1,80}$/.test(askId)) return null;
  const [row] = await tx
    .select({
      ask: asks,
      state: cases.state,
      subject: cases.subject,
      message: cases.message,
      reported: cases.createdAt,
      customer: sql<string>`coalesce(${shopCustomers.name}, ${cases.fromEmail})`,
    })
    .from(asks)
    .innerJoin(cases, eq(cases.id, asks.caseId))
    .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
    .where(eq(asks.id, askId));
  if (!row) return null;
  const { ask } = row;
  const [proposal] = ask.proposalId
    ? await tx.select().from(proposals).where(eq(proposals.id, ask.proposalId))
    : [];
  const [decision] = await tx
    .select()
    .from(decisions)
    .where(eq(decisions.askId, askId));
  const [newer] = await tx
    .select({ id: asks.id })
    .from(asks)
    // Compared in the database: a Date keeps milliseconds, Postgres keeps microseconds.
    .where(
      and(
        eq(asks.caseId, ask.caseId),
        gt(
          asks.createdAt,
          sql`(select created_at from asks a where a.id = ${askId})`,
        ),
      ),
    )
    .orderBy(sql`${asks.createdAt} desc`)
    .limit(1);
  const order =
    proposal?.orderNumber != null
      ? await getOrder(tx, proposal.orderNumber)
      : null;
  const cited = proposal
    ? citedWords(proposal.clauses, await bookOf(tx, ask.caseId))
    : [];
  return {
    ...row,
    proposal: proposal ?? null,
    decision: decision ?? null,
    newer: newer?.id ?? null,
    order,
    cited,
  };
}
export type AskDetail = NonNullable<Awaited<ReturnType<typeof askDetail>>>;
