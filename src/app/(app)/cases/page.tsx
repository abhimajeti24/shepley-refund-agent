import { desc, eq, sql } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { whoWrote } from "@/asks/queries";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { caseEvents, cases, proposals, shopCustomers } from "@/db/schema";
import { day, money } from "@/lib/format";
import { setUp } from "@/shop/ready";
import { currencyIn, storeOf } from "@/shop/store";
import { FirstSteps } from "../shop/first-steps";
import { NewTicketLink } from "./new/new-ticket";
import { type CaseState, cost, StateWord, states } from "./state";

export const metadata: Metadata = { title: "Cases" };

// Carrying out lasts seconds, so it has no filter of its own.
const filters: CaseState[] = [
  "waiting",
  "working",
  "in_doubt",
  "closed",
  "taken_over",
];

const sheet =
  "-mx-4 mt-6 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x";
const cell = "px-3 py-3 align-top";
const firstCell = `${cell} pl-4 sm:pl-5`;
const lastCell = `${cell} pr-4 text-right tabular-nums sm:pr-5`;
const wide = "hidden sm:table-cell"; // on a phone these sit under the customer

export default async function Cases({ searchParams }: PageProps<"/cases">) {
  const asked = (await searchParams).state;
  const state = filters.find((s) => s === asked);
  const member = await pageMember(state ? `/cases?state=${state}` : "/cases");
  const { rows, store, setup } = await withWorkspace(
    member.workspaceId,
    async (tx) => {
      const store = await storeOf(tx);
      const rows = await tx
        .select({
          id: cases.id,
          state: cases.state,
          subject: cases.subject,
          createdAt: cases.createdAt,
          customer: whoWrote,
          amountCents: sql<
            number | null
          >`(select ${proposals.amountCents} from ${proposals} where ${proposals.caseId} = ${cases.id} order by ${proposals.createdAt} desc limit 1)`,
          costMicros: sql<number>`(select coalesce(sum(${caseEvents.costMicros}), 0)::int from ${caseEvents} where ${caseEvents.caseId} = ${cases.id})`,
        })
        .from(cases)
        .leftJoin(shopCustomers, eq(shopCustomers.id, cases.customerId))
        .where(state ? eq(cases.state, state) : undefined)
        .orderBy(desc(cases.createdAt))
        // ponytail: the newest 200; pages when a shop has more.
        .limit(200);
      return { rows, store, setup: await setUp(tx, store) };
    },
  );
  const currency = currencyIn(store);

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <h1 className="text-2xl font-semibold">Cases</h1>
        {store && setup.ready && hasRole(member.role, "approver") && (
          <NewTicketLink />
        )}
      </div>
      <nav aria-label="Filter by state" className="mt-4 flex flex-wrap gap-2">
        {[undefined, ...filters].map((s) => (
          <Link
            key={s ?? "all"}
            href={s ? `/cases?state=${s}` : "/cases"}
            aria-current={s === state ? "page" : undefined}
            className="flex min-h-11 items-center rounded-sm border border-slate bg-paper px-4 transition-colors hover:bg-sheet aria-[current]:border-carbon aria-[current]:bg-carbon aria-[current]:font-semibold aria-[current]:text-on-carbon"
          >
            {s ? states[s].word : "All"}
          </Link>
        ))}
      </nav>
      {/* Above the cases there are: it says why no new one can come. */}
      {!state && (
        <FirstSteps of={setup} admin={hasRole(member.role, "admin")} />
      )}
      {rows.length ? (
        <div className={sheet}>
          <table className="w-full text-left">
            <thead className="text-sm text-slate">
              <tr>
                <th scope="col" className={`${firstCell} font-normal`}>
                  Case
                </th>
                <th scope="col" className={`${cell} font-normal`}>
                  State
                </th>
                <th scope="col" className={`${lastCell} font-normal`}>
                  Amount
                </th>
                <th scope="col" className={`${lastCell} ${wide} font-normal`}>
                  Model cost
                </th>
                <th scope="col" className={`${lastCell} ${wide} font-normal`}>
                  Started
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line border-t border-line">
              {rows.map((c) => (
                <tr
                  key={c.id}
                  className="relative transition-colors hover:bg-sheet"
                >
                  <td className={firstCell}>
                    {/* after:inset-0 covers the row, so anywhere on it opens the case. */}
                    <Link
                      href={`/cases/${c.id}`}
                      prefetch={false}
                      className="font-semibold break-words text-carbon underline-offset-4 after:absolute after:inset-0 hover:underline"
                    >
                      {c.customer}
                    </Link>
                    {c.subject && (
                      <span className="block text-sm break-words text-slate">
                        {c.subject}
                      </span>
                    )}
                  </td>
                  <td className={cell}>
                    <StateWord state={c.state} />
                  </td>
                  <td className={lastCell}>
                    {c.amountCents === null
                      ? "–"
                      : money(c.amountCents, currency)}
                  </td>
                  <td className={`${lastCell} ${wide}`}>
                    {cost(c.costMicros)}
                  </td>
                  <td className={`${lastCell} ${wide}`}>{day(c.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="mt-6 text-slate">
          {state ? (
            `No ${states[state].word.toLowerCase()} cases.`
          ) : (
            <>
              No cases yet.{" "}
              {!store && (
                <Link
                  href="/asks"
                  className="text-carbon underline underline-offset-4 hover:no-underline"
                >
                  Run a sample case from Asks.
                </Link>
              )}
            </>
          )}
        </p>
      )}
    </>
  );
}
