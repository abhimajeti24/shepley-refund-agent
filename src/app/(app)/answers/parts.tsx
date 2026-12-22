import Link from "next/link";
import { actionsInWords, day, plural, whenInWords } from "@/lib/format";
import { type Answer, REVIEW_DAYS, type Standing } from "@/memory/answers";
import { NewTab } from "./answer-form";

export const needsReview = (s: Standing) => s !== "active" && s !== "retired";

/** What it allows and when, who said so, and how far it has been relied on. */
export function Terms({
  answer: a,
  standing,
  who,
  uses,
}: {
  answer: Answer;
  standing: Standing;
  who: string;
  uses: number;
}) {
  return (
    <>
      <p className="mt-1 max-w-prose break-words">
        {actionsInWords(a.actions)} · {whenInWords(a.when)}
      </p>
      <p className="mt-1 flex flex-wrap gap-x-4 text-sm text-slate tabular-nums">
        <span>
          {who}, {day(a.createdAt)}
        </span>
        <span>{uses ? `used in ${plural(uses, "case")}` : "not used yet"}</span>
        {standing === "active" && <span>review by {day(a.reviewOn)}</span>}
        {a.retiredAt && <span>retired {day(a.retiredAt)}</span>}
      </p>
    </>
  );
}

/** Why an answer waits to be looked at. Canary, because a person is needed. */
export function WhyReview({
  answer: a,
  standing,
  wrongOn,
  newTab = false,
}: {
  answer: Answer;
  standing: Standing;
  wrongOn: string | null;
  /** Beside a form, whose words would be lost by leaving the page. */
  newTab?: boolean;
}) {
  return (
    <p className="mt-3 rounded-sm bg-canary px-4 py-2.5 break-words text-on-fill">
      {standing === "policy_changed" && "The policy changed."}
      {standing === "review_due" && `Not looked at for ${REVIEW_DAYS} days.`}
      {standing === "wrong" && (
        <>
          Marked wrong on{" "}
          <Link
            href={`/cases/${a.wrongCase}`}
            target={newTab ? "_blank" : undefined}
            className="underline underline-offset-4 hover:no-underline"
          >
            {wrongOn}
            {newTab && <NewTab />}
          </Link>
          .
        </>
      )}{" "}
      Shepley asks until someone looks at it.
    </p>
  );
}
