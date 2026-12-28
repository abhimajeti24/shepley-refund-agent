import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { nameOf } from "@/auth/names";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { withWorkspace } from "@/db/client";
import { caseName, day } from "@/lib/format";
import { countsFor } from "@/memory/answers";
import { answerDetail, editOf } from "@/memory/queries";
import { builtIn } from "@/shop/policy";
import { storeOf } from "@/shop/store";
import { sheet } from "../../asks/screen";
import { StateWord } from "../../cases/state";
import { EditAnswer } from "../answer-form";
import { AnswerButtons } from "../buttons";
import { needsReview, Terms, WhyReview } from "../parts";

export const metadata: Metadata = { title: "Answer" };

const link =
  "inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline";
const band = "border-t border-line px-4 py-5 sm:px-6";

export default async function AnswerPage({
  params,
  searchParams,
}: PageProps<"/answers/[id]">) {
  const { id } = await params;
  const member = await pageMember(`/answers/${id}`);
  const approver = hasRole(member.role, "approver");
  const found = await withWorkspace(member.workspaceId, async (tx) => {
    const detail = await answerDetail(tx, id, new Date());
    return (
      detail && {
        ...detail,
        edit:
          approver && !detail.otherDays
            ? await editOf(tx, detail.answer)
            : null,
        samples: (await storeOf(tx)) === null,
      }
    );
  });
  if (!found) notFound();
  const { answer, stops, otherDays, uses, replacedBy, wrongOn, edit } = found;
  const { newestPolicy } = found;
  /** What this page shows of its state, for the changes made from it. */
  const seen = { stops, wrongAt: answer.wrongAt, newestPolicy };

  if (edit && (await searchParams).edit)
    return (
      <article className={`px-4 py-5 sm:px-6 ${sheet}`}>
        {needsReview(stops) && (
          <div className="mb-5">
            <WhyReview
              answer={answer}
              stops={stops}
              otherDays={otherDays}
              wrongOn={wrongOn}
              newTab
            />
          </div>
        )}
        <EditAnswer id={id} offer={edit} seen={seen} />
      </article>
    );
  return (
    <>
      <Link href="/answers" className={link}>
        All answers
      </Link>
      <article className={`mt-2 ${sheet}`}>
        <header className="px-4 py-5 sm:px-6">
          <h1
            id={`ruling-${id}`}
            className="max-w-prose text-2xl font-semibold break-words"
          >
            {answer.ruling}
          </h1>
          <Terms
            answer={answer}
            stops={stops}
            who={await nameOf(answer.decidedBy, member)}
            uses={uses.length}
          />
          {needsReview(stops) && (
            <WhyReview
              answer={answer}
              stops={stops}
              otherDays={otherDays}
              wrongOn={wrongOn}
            />
          )}
          {String(stops) === "policy_changed" && (
            <p className="mt-3 max-w-prose">
              It still counts for{" "}
              {found.samples &&
                countsFor(answer, builtIn.policyVersion) &&
                "sample cases and for "}
              cases opened under a policy it was given or confirmed for.
            </p>
          )}
          {answer.retiredAt && (
            <p className="mt-3">
              {replacedBy ? (
                <>
                  This answer was edited since.{" "}
                  <Link href={`/answers/${replacedBy}`} className={link}>
                    Open the newest version
                  </Link>
                </>
              ) : (
                "This answer is no longer used."
              )}
            </p>
          )}
          {approver && !answer.retiredAt && (
            <AnswerButtons
              id={id}
              review={needsReview(stops) && !otherDays ? seen : null}
              canEdit={edit !== null}
              uses={uses.length}
              recent={uses.slice(0, 10)}
            />
          )}
        </header>
        <section className={band}>
          <h2 className="font-semibold">The question</h2>
          <p className="mt-1 max-w-prose break-words">{answer.question}</p>
          <Link href={`/cases/${answer.fromCase}`} className={link}>
            Open the case it came from
          </Link>
        </section>
        <section id="cases" aria-labelledby="cases-title" className={band}>
          <h2 id="cases-title" className="font-semibold">
            Cases it was used on
          </h2>
          {uses.length ? (
            <ul className="mt-1 divide-y divide-line">
              {uses.map((u) => (
                <li
                  key={u.caseId}
                  className="flex flex-wrap items-center gap-x-4 py-1"
                >
                  <Link
                    href={`/cases/${u.caseId}`}
                    prefetch={false}
                    className={`min-w-0 flex-1 ${link}`}
                  >
                    <span className="min-w-0 break-words">
                      {caseName(u.subject)}
                    </span>
                  </Link>
                  <StateWord state={u.state} />
                  <span className="text-slate tabular-nums">{day(u.at)}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1 text-slate">
              It hasn&rsquo;t been used on a case yet.
            </p>
          )}
        </section>
      </article>
    </>
  );
}
