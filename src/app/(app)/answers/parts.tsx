import Link from "next/link";
import {
  actionsInWords,
  caseName,
  day,
  plural,
  whenInWords,
} from "@/lib/format";
import { type Answer, REVIEW_DAYS, type Stop } from "@/memory/answers";
import { NewTab } from "./answer-form";

export const needsReview = (stops: Stop[]) =>
  stops.length > 0 && !stops.includes("retired");

/** What it allows and when, who said so, and how far it has been relied on. */
export function Terms({
  answer: a,
  stops,
  who,
  uses,
}: {
  answer: Answer;
  stops: Stop[];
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
        {!stops.length && <span>review by {day(a.reviewOn)}</span>}
        {a.retiredAt && <span>retired {day(a.retiredAt)}</span>}
      </p>
    </>
  );
}

/** Every reason an answer waits to be looked at. Canary, because a person is needed. */
export function WhyReview({
  answer: a,
  stops,
  otherDays,
  wrongOn,
  newTab = false,
}: {
  answer: Answer;
  stops: Stop[];
  /** Said when it can only be stopped, so nobody is asked to look at it. */
  otherDays: string | null;
  wrongOn: string | null;
  /** Beside a form, whose words would be lost by leaving the page. */
  newTab?: boolean;
}) {
  return (
    <p className="mt-3 rounded-sm bg-canary px-4 py-2.5 break-words text-on-fill">
      {stops.includes("wrong") && (
        <>
          Marked wrong on{" "}
          <Link
            href={`/cases/${a.wrongCase}`}
            target={newTab ? "_blank" : undefined}
            className="underline underline-offset-4 hover:no-underline"
          >
            {caseName(wrongOn, true)}
            {newTab && <NewTab />}
          </Link>
          .{" "}
        </>
      )}
      {stops.includes("policy_changed") && (
        <>
          The policy changed.{" "}
          <Link
            href="/policy#versions"
            prefetch={false}
            target={newTab ? "_blank" : undefined}
            className="underline underline-offset-4 hover:no-underline"
          >
            See what changed
            {newTab && <NewTab />}
          </Link>
          .{" "}
        </>
      )}
      {stops.includes("review_due") &&
        `Not looked at for ${REVIEW_DAYS} days. `}
      {otherDays ??
        // The other reasons stop it for every case.
        (String(stops) === "policy_changed"
          ? "For cases under the new policy, Shepley asks until someone looks at it."
          : "Shepley asks until someone looks at it.")}
    </p>
  );
}
