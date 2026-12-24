import type { Metadata } from "next";
import Link from "next/link";
import { nameOf } from "@/auth/names";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { type Listed, listAnswers } from "@/memory/queries";
import { sheet } from "../asks/screen";
import { AnswerButtons, SeeCases } from "./buttons";
import { needsReview, Terms, WhyReview } from "./parts";

export const metadata: Metadata = { title: "Answers" };

export default async function Answers() {
  const member = await pageMember("/answers");
  const all = await withWorkspace(member.workspaceId, (tx) =>
    listAnswers(tx, new Date()),
  );
  const names = new Map(
    await Promise.all(
      [...new Set(all.map((a) => a.decidedBy))].map(
        async (id) => [id, await nameOf(id, member)] as const,
      ),
    ),
  );
  const approver = hasRole(member.role, "approver");
  const active = all.filter((a) => !a.stops.length);
  const review = all.filter((a) => needsReview(a.stops));
  const retired = all.filter((a) => a.retiredAt);
  const rows = (answers: Listed[]) => (
    <ul className={`mt-3 divide-y divide-line ${sheet}`}>
      {answers.map((a) => (
        <li key={a.id} className="px-4 py-4 sm:px-6">
          <h3
            id={`ruling-${a.id}`}
            className="max-w-prose text-lg font-semibold break-words"
          >
            <Link
              href={`/answers/${a.id}`}
              prefetch={false}
              className="underline-offset-4 hover:underline"
            >
              {a.ruling}
            </Link>
          </h3>
          <Terms
            answer={a}
            stops={a.stops}
            who={names.get(a.decidedBy) ?? "Someone"}
            uses={a.uses}
          />
          {needsReview(a.stops) && (
            <WhyReview
              answer={a}
              stops={a.stops}
              otherDays={a.otherDays}
              wrongOn={a.wrongOn}
            />
          )}
          {approver && !a.retiredAt ? (
            <AnswerButtons
              id={a.id}
              review={
                needsReview(a.stops) && !a.otherDays
                  ? {
                      stops: a.stops,
                      wrongAt: a.wrongAt,
                      newestPolicy: a.newestPolicy,
                    }
                  : null
              }
              canEdit={!a.otherDays}
              uses={a.uses}
              recent={a.recent}
              seeCases
            />
          ) : (
            <p className="mt-1">
              <SeeCases id={a.id} />
            </p>
          )}
        </li>
      ))}
    </ul>
  );

  return (
    <>
      <h1 className="text-2xl font-semibold">Answers</h1>
      {all.length === 0 && (
        <p className="mt-6 max-w-prose text-slate">
          No answers yet. After you approve a judgement question, you can save
          your answer here.
        </p>
      )}
      {active.length > 0 && (
        <section aria-labelledby="in-use">
          <h2 id="in-use" className="mt-8 text-lg font-semibold">
            In use ({active.length})
          </h2>
          {rows(active)}
        </section>
      )}
      {review.length > 0 && (
        <section aria-labelledby="review">
          <h2 id="review" className="mt-8 text-lg font-semibold">
            Needs review ({review.length})
          </h2>
          {rows(review)}
        </section>
      )}
      {retired.length > 0 && (
        <details className="mt-8">
          <summary className="flex min-h-11 w-fit cursor-pointer items-center text-carbon underline underline-offset-4">
            Retired ({retired.length})
          </summary>
          <h2 className="sr-only">Retired answers</h2>
          {rows(retired)}
        </details>
      )}
    </>
  );
}
