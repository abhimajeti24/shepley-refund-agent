import { and, desc, eq, isNotNull } from "drizzle-orm";
import Link from "next/link";
import type { ReactNode } from "react";
import type { Member } from "@/auth/guard";
import { nameOf } from "@/auth/names";
import type { Tx } from "@/db/client";
import {
  asks,
  cases,
  decisions,
  executions,
  proposals,
  shopOrders,
} from "@/db/schema";
import { longDay } from "@/lib/format";
import { currencyOf } from "@/shop/store";
import { done, outcomes } from "./story";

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
    .select({ state: executions.state, at: executions.updatedAt, p: proposals })
    .from(executions)
    .innerJoin(proposals, eq(proposals.id, executions.proposalId))
    .where(eq(proposals.caseId, caseId));
  // A case carries out one action at most. What was held back did nothing.
  const did = carried.find((x) => !["refused", "undone"].includes(x.state));
  const decided = await tx
    .select({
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
  // One that a store left behind was taken over by nobody, on no day of its own.
  const ended = found.state === "closed" ? did?.at : takenOver?.at;
  const number = did && did.p.action !== "reply_only" && did.p.orderNumber;
  return {
    title: `Case ${found.state === "closed" ? "closed" : "taken over"}${ended ? ` on ${longDay(ended)}` : ""}`,
    blankedOn: longDay(found.blankedAt),
    done: !did
      ? "Nothing was changed on an order"
      : did.state === "done"
        ? done(did.p, await currencyOf(tx))
        : outcomes.in_doubt,
    order: number
      ? {
          number,
          /** Only one that something was done on is kept. */
          kept:
            (await tx.$count(shopOrders, eq(shopOrders.number, number))) > 0,
        }
      : null,
    approvedBy: await said(decided.find((d) => d.proposalId === did?.p.id)),
    takenOverBy: await said(takenOver),
  };
}

const Fact = ({ name, children }: { name: string; children: ReactNode }) => (
  <div>
    <dt className="text-sm text-slate">{name}</dt>
    <dd className="mt-0.5 break-words tabular-nums">{children}</dd>
  </div>
);

export function Blanked({
  left: { title, blankedOn, done, order, approvedBy, takenOverBy },
}: {
  left: NonNullable<Awaited<ReturnType<typeof whatIsLeft>>>;
}) {
  return (
    <>
      <h1 className="mt-2 text-2xl font-semibold">{title}</h1>
      <p className="mt-2 max-w-prose">
        The customer&rsquo;s name, address and messages were deleted on{" "}
        {blankedOn}.
      </p>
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
        {approvedBy && <Fact name="Approved by">{approvedBy}</Fact>}
        {takenOverBy && <Fact name="Taken over by">{takenOverBy}</Fact>}
      </dl>
    </>
  );
}
