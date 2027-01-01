import { and, desc, eq, isNotNull } from "drizzle-orm";
import Link from "next/link";
import type { ReactNode } from "react";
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
  shopOrders,
} from "@/db/schema";
import { actionNouns, longDay } from "@/lib/format";
import { doneByHand } from "@/shop/by-hand";
import { sentOf } from "@/shop/sent";
import { currencyIn, storeOf } from "@/shop/store";
import { didntGoOut, done, onTheirWord, toKnow, wordOf } from "./story";

/**
 * What a case still tells once its customer's words were deleted. Null while
 * they are there, and for a case that is not.
 */
export async function whatIsLeft(tx: Tx, caseId: string, member: Member) {
  const [found] = await tx
    .select({ state: cases.state, blankedAt: cases.blankedAt })
    .from(cases)
    .where(and(eq(cases.id, caseId), isNotNull(cases.blankedAt)));
  if (!found?.blankedAt) return null;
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
  const store = await storeOf(tx);
  // A case carries out one action at most. What was held back did nothing, nor did
  // what a store had only claimed.
  const did = carried.find(
    (x) =>
      !["refused", "undone"].includes(x.state) &&
      !(store && x.state === "pending" && !x.sentAt),
  );
  const sent = await sentOf(tx, caseId);
  /** A person said that it didn't go out. */
  const not = sent?.state === "refused" ? sent : null;
  const decided = await tx
    .select({
      askId: decisions.askId,
      choice: decisions.choice,
      proposalId: decisions.proposalId,
      userId: decisions.userId,
      at: decisions.createdAt,
    })
    .from(decisions)
    .innerJoin(asks, eq(asks.id, decisions.askId))
    .where(eq(asks.caseId, caseId))
    .orderBy(desc(decisions.createdAt));
  const said = async (d: (typeof decided)[number] | undefined) =>
    d && `${await nameOf(d.userId, member)}, ${longDay(d.at)}`;
  const takenOver = decided.find((d) => d.choice === "take_over");
  // One that a store left behind, or that a run could not go on with, was taken
  // over by nobody, on no day of its own.
  const ended = found.state === "closed" ? did?.at : takenOver?.at;
  const title =
    found.state === "closed"
      ? "Case closed"
      : takenOver
        ? "Case taken over"
        : "Case not finished by Shepley";
  const events = await tx
    .select({ kind: caseEvents.kind, data: caseEvents.data })
    .from(caseEvents)
    .where(eq(caseEvents.caseId, caseId));
  const word = did && onTheirWord(wordOf(decided, events), did.p.action);
  const about = did?.p ?? not?.p;
  const number = about && about.action !== "reply_only" && about.orderNumber;
  return {
    title: ended ? `${title} on ${longDay(ended)}` : title,
    blankedOn: longDay(found.blankedAt),
    // No more than Shepley knows. What a person did in the shop is not in here,
    // nor whether staff passed the reply on.
    done: not
      ? didntGoOut(not, currencyIn(store), wordOf(decided, events, "take_over"))
      : !did
        ? `Shepley changed nothing on an order.${takenOver ? " A person took the case over to finish it." : ""}`
        : did.state !== "done"
          ? `The ${actionNouns[did.p.action]} may or may not have gone through. Shepley does not know.`
          : did.p.action === "reply_only"
            ? "A reply was written. Shepley changed nothing on an order."
            : (word ?? done(did.p, currencyIn(store), store !== null)),
    order: number
      ? {
          number,
          /** Only one that something was done on is kept. */
          kept:
            (await tx.$count(shopOrders, eq(shopOrders.number, number))) > 0,
        }
      : null,
    approvedBy: await said(decided.find((d) => d.proposalId === did?.p.id)),
    /** Whether that was their word that it is done in Shopify. */
    saidDone: store !== null && did !== undefined && doneByHand(did.p.action),
    takenOverBy: await said(takenOver),
    /** What whoever has it needs to know first. */
    first: (await toKnow(tx, caseId)).first,
  };
}

/** What has to be known before anybody does something by hand. */
export const First = ({ first }: { first: string[] }) =>
  first.length > 0 && (
    <div className="mt-4 grid max-w-prose gap-2">
      {first.map((text) => (
        <p key={text}>{text}</p>
      ))}
    </div>
  );

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-slate">{name}</dt>
    <dd className="mt-0.5 break-words tabular-nums">{children}</dd>
  </div>
);

export function Blanked({
  left: {
    title,
    blankedOn,
    done,
    order,
    approvedBy,
    saidDone,
    takenOverBy,
    first,
  },
}: {
  left: NonNullable<Awaited<ReturnType<typeof whatIsLeft>>>;
}) {
  return (
    <>
      <h1 className="mt-2 text-2xl font-semibold">{title}</h1>
      <p className="mt-2 max-w-prose">
        The customer&rsquo;s name, address and messages were deleted from this
        case on {blankedOn}.
      </p>
      <First first={first} />
      <dl className="-mx-4 mt-6 grid gap-x-6 gap-y-5 border-y border-line bg-paper px-4 py-5 sm:mx-0 sm:grid-cols-2 sm:rounded-sm sm:border-x sm:px-6">
        <Fact name="What was done">{done}</Fact>
        {order && (
          <Fact name="Order">
            {order.kept ? (
              <Link
                href={`/shop/${order.number}`}
                prefetch={false}
                className="text-carbon underline underline-offset-4 hover:no-underline"
              >
                {order.number}
              </Link>
            ) : (
              order.number
            )}
          </Fact>
        )}
        {approvedBy && (
          <Fact name={saidDone ? "Said to be done by" : "Approved by"}>
            {approvedBy}
          </Fact>
        )}
        {takenOverBy && <Fact name="Taken over by">{takenOverBy}</Fact>}
      </dl>
    </>
  );
}
