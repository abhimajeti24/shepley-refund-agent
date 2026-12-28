"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import {
  actionNames,
  caseName,
  intentWords,
  plural,
  statusWords,
} from "@/lib/format";
import type { When } from "@/memory/answers";
import type { Kind } from "@/memory/questions";
import type { From, NotForNew, Offer, Seen, Settled } from "@/memory/save";
import { useDesk, usePanelFocus } from "../asks/keys";
import {
  type Changed,
  type Other,
  type Preview,
  previewAction,
  saveAnswerAction,
} from "./actions";
import { ifLost } from "./buttons";
import { useSay } from "./said";

const link =
  "inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline";
const box =
  "min-h-11 rounded-sm border border-slate bg-paper px-3 text-ink caret-carbon aria-invalid:border-red";

type Days =
  | "daysLateAtLeast"
  | "daysSinceDeliveryAtMost"
  | "daysSinceOrderAtMost";
/** The day limits in words, and the kind of question each is offered for. */
const dayLimits: {
  key: Days;
  before: string;
  after: string;
  min: number;
  kind: Kind;
}[] = [
  {
    key: "daysLateAtLeast",
    before: "Late by at least",
    after: "days",
    min: 1,
    kind: "late_parcel",
  },
  {
    key: "daysSinceDeliveryAtMost",
    before: "Reported within",
    after: "days of delivery",
    min: 0,
    kind: "late_parcel",
  },
  {
    key: "daysSinceOrderAtMost",
    before: "Reported within",
    after: "days of ordering",
    min: 0,
    kind: "final_sale_damage",
  },
];
/** Whole days up to a year, null for no limit, or undefined for neither. */
function daysIn(text: string, min: number): number | null | undefined {
  const t = text.trim();
  if (!t) return null;
  const n = Number(t);
  return /^\d{1,3}$/.test(t) && n >= min && n <= 365 ? n : undefined;
}

const row = "grid gap-1.5 sm:grid-cols-[6rem_minmax(0,1fr)] sm:gap-x-4";

/** A saved answer's words, what it allows and when it holds. */
function AnswerForm({
  from,
  offer: { kind, may, draft, facts },
  title,
  level,
  heading,
  off = false,
  hold = false,
  done,
  instead,
}: {
  from: From;
  /** Where the form starts. What a person typed is kept when this changes. */
  offer: Offer;
  title: string;
  level: 1 | 2 | 3;
  heading: RefObject<HTMLHeadingElement | null>;
  off?: boolean;
  /** Undo is open. Actions run one at a time, so a check could make it late. */
  hold?: boolean;
  done: (made: Extract<Changed, { ok: true }>) => void;
  /** What to press to save nothing. */
  instead: ReactNode;
}) {
  const ids = useId();
  const [question, setQuestion] = useState(draft.question);
  const [ruling, setRuling] = useState(draft.ruling);
  const [actions, setActions] = useState(draft.actions);
  const [days, setDays] = useState<Record<Days, string>>({
    daysLateAtLeast: String(draft.when.daysLateAtLeast ?? ""),
    daysSinceDeliveryAtMost: String(draft.when.daysSinceDeliveryAtMost ?? ""),
    daysSinceOrderAtMost: String(draft.when.daysSinceOrderAtMost ?? ""),
  });
  const [category, setCategory] = useState(draft.when.category);
  const [orderStatus, setOrderStatus] = useState(draft.when.orderStatus);
  const [preview, setPreview] = useState<Preview | "failed" | null>(null);
  const [others, setOthers] = useState<Other[]>([]);
  const [endsForNew, setEndsForNew] = useState(false);
  const [asked, setAsked] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<ReactNode>(null);
  const overlap = useRef<HTMLDivElement>(null);
  const saveButton = useRef<HTMLButtonElement>(null);
  const unready = useBeforeScripts();

  const limits = dayLimits.filter(
    (d) => d.kind === kind || draft.when[d.key] !== null,
  );
  const wrongDays = limits.filter(
    (d) => daysIn(days[d.key], d.min) === undefined,
  );
  const when: When = {
    ...draft.when,
    ...Object.fromEntries(
      limits.map((d) => [d.key, daysIn(days[d.key], d.min) ?? null]),
    ),
    category,
    orderStatus,
  };
  // A yes can be widened to the other yes. A reply allows nothing else.
  const choices = draft.actions.includes("reply_only")
    ? null
    : may.filter((a) => a !== "reply_only");
  // A choice its own case does not meet could not be saved, so none is offered.
  const categories = new Set(
    [
      draft.when.category,
      facts.categories.length === 1 && facts.categories[0],
      // Shopify's products often have no type, and that is nothing to choose.
    ].filter((c): c is string => !!c),
  );
  const statuses = new Set(
    [draft.when.orderStatus, facts.orderStatus as When["orderStatus"]].filter(
      (s) => s !== null,
    ),
  );
  const reader = kind === "policy_silent" || kind === "policy_conflict";

  // As text, so the effect runs again only when what it says has changed.
  const about = "askId" in from ? from : { answerId: from.answerId };
  const lookup = wrongDays.length
    ? null
    : JSON.stringify({ from: about, when });
  useEffect(() => {
    if (!lookup || hold) return;
    let old = false;
    const wait = setTimeout(async () => {
      const { from, when } = JSON.parse(lookup);
      const found = await previewAction(from, { when }).catch(ifLost(null));
      if (old) return;
      setPreview(found ?? "failed");
      if (!found) return;
      setOthers(found.overlaps);
      setEndsForNew(!!found.endsForNew);
    }, 400);
    return () => {
      old = true;
      clearTimeout(wait);
    };
  }, [lookup, hold]);
  // Pressing Save again leads there again.
  useEffect(() => {
    if (asked) overlap.current?.focus();
  }, [asked]);

  async function save(choice?: Settled["choice"]) {
    if (busy || off) return;
    setProblem(null);
    setTried(true);
    const first = !question.trim()
      ? `${ids}-question`
      : !ruling.trim()
        ? `${ids}-ruling`
        : !actions.length
          ? `${ids}-${choices?.[0]}`
          : wrongDays.length && `${ids}-${wrongDays[0].key}`;
    if (first) return document.getElementById(first)?.focus();
    setBusy(true);
    const result = await saveAnswerAction(
      from,
      { question, ruling, actions, when },
      choice && { ids: others.map((o) => o.id), choice },
    ).catch(ifLost(null));
    if (result?.ok) return done(result);
    setBusy(false);
    if (result?.others) {
      setOthers(result.others);
      setEndsForNew(!!result.endsForNew);
      if (result.others.length) return setAsked((n) => n + 1);
      // What was shown is gone, and the button that was pressed with it.
      setProblem(
        `The other ${many ? "answers are" : "answer is"} no longer in the way. Save again.`,
      );
      return saveButton.current?.focus();
    }
    setProblem(
      result?.problem ?? (
        <>
          No reply came back, so this may or may not be saved. Look in{" "}
          <Link
            href="/answers"
            target="_blank"
            className="text-carbon underline underline-offset-4 hover:no-underline"
          >
            Answers
            <NewTab />
          </Link>{" "}
          before you save again.
        </>
      ),
    );
  }

  const H = `h${level}` as const;
  const noAction = tried && !actions.length;
  const many = others.length > 1;
  return (
    <form
      aria-labelledby={`${ids}-title`}
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <H
        ref={heading}
        id={`${ids}-title`}
        tabIndex={-1}
        className={`scroll-mt-32 font-semibold focus:outline-none ${level === 1 ? "text-2xl" : "text-lg"}`}
      >
        {title}
      </H>
      <div className="mt-4 grid gap-5">
        {reader ? (
          <Words
            id={`${ids}-question`}
            name="Question"
            value={question}
            onChange={setQuestion}
            missing={tried && "Write the question first."}
            note="Shepley compares new cases with these words. Leave out names and order numbers."
          />
        ) : (
          <div className={row}>
            <span className="text-slate">Question</span>
            <p className="break-words">{draft.question}</p>
          </div>
        )}
        <Words
          id={`${ids}-ruling`}
          name="Answer"
          value={ruling}
          onChange={setRuling}
          missing={tried && "Write your answer first."}
          note="Up to 300 characters. Shepley follows these words."
        />
        {/* biome-ignore lint/a11y/useSemanticElements: a fieldset's legend cannot sit in the grid. */}
        <div role="group" aria-labelledby={`${ids}-do`} className={row}>
          <span id={`${ids}-do`} className="text-slate sm:pt-2.5">
            Do this
          </span>
          {choices ? (
            <div>
              <div className="flex flex-wrap gap-x-6">
                {choices.map((a) => (
                  <label
                    key={a}
                    className="flex min-h-11 cursor-pointer items-center gap-x-2.5"
                  >
                    <input
                      id={`${ids}-${a}`}
                      type="checkbox"
                      checked={actions.includes(a)}
                      onChange={(e) =>
                        setActions(
                          choices.filter((c) =>
                            c === a ? e.target.checked : actions.includes(c),
                          ),
                        )
                      }
                      aria-describedby={noAction ? `${ids}-do-note` : undefined}
                      className="size-5 cursor-pointer"
                    />
                    {actionNames[a]}
                  </label>
                ))}
              </div>
              {noAction && (
                <p id={`${ids}-do-note`} className="text-sm text-red">
                  Tick at least one.
                </p>
              )}
            </div>
          ) : (
            <p className="sm:pt-2.5">{actionNames.reply_only}</p>
          )}
        </div>
        {/* biome-ignore lint/a11y/useSemanticElements: as above. */}
        <div role="group" aria-labelledby={`${ids}-when`} className={row}>
          <span id={`${ids}-when`} className="text-slate sm:pt-2.5">
            When
          </span>
          <div className="grid gap-3">
            {when.intent && (
              <p className="sm:pt-2.5">
                {intentWords[when.intent].replace(/^t/, "T")}
              </p>
            )}
            {limits.map((d) => {
              const id = `${ids}-${d.key}`;
              const bad = wrongDays.includes(d);
              return (
                <div key={d.key}>
                  <div className="flex flex-wrap items-center gap-x-2.5">
                    <label id={`${id}-before`} htmlFor={id}>
                      {d.before}
                    </label>
                    <input
                      id={id}
                      inputMode="numeric"
                      autoComplete="off"
                      value={days[d.key]}
                      onChange={(e) =>
                        setDays({ ...days, [d.key]: e.target.value })
                      }
                      aria-labelledby={`${id}-before ${id}-after`}
                      aria-invalid={bad || undefined}
                      aria-describedby={bad ? `${id}-note` : `${ids}-empty`}
                      className={`${box} w-16 text-center tabular-nums`}
                    />
                    <span id={`${id}-after`}>{d.after}</span>
                  </div>
                  {bad && (
                    <p id={`${id}-note`} className="mt-1 text-sm text-red">
                      Use whole days, from {d.min} to 365.
                    </p>
                  )}
                </div>
              );
            })}
            {reader && (
              <Pick
                name="The order is"
                value={orderStatus}
                options={[...statuses].map((s) => [s, statusWords[s]])}
                onPick={(s) => setOrderStatus(s as When["orderStatus"])}
              />
            )}
            <Pick
              name="Product type"
              value={category}
              options={[...categories].map((c) => [c, c])}
              onPick={setCategory}
            />
            {limits.length > 0 && (
              <p id={`${ids}-empty`} className="text-sm text-slate">
                An empty box sets no limit.
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="mt-5 border-t border-line pt-4">
        <output className="block tabular-nums">
          {wrongDays.length
            ? "Fix the days to see what this matches."
            : hold
              ? "Your past cases are checked once Undo closes."
              : preview === "failed"
                ? "Your past cases couldn't be checked just now."
                : preview
                  ? `Matches ${preview.matches.length} of your last ${plural(preview.of, "case")}.`
                  : "Checking your past cases…"}
        </output>
        {!wrongDays.length &&
          preview !== "failed" &&
          !!preview?.matches.length && (
            <details>
              <summary className="flex min-h-11 w-fit cursor-pointer items-center text-carbon underline underline-offset-4">
                See them
              </summary>
              <CaseLinks cases={preview.matches} newTab />
            </details>
          )}
        <p className="text-sm text-slate">
          Cases from before saved answers existed are not counted.
        </p>
      </div>

      {others.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: it takes focus, and is no set of fields.
        <div
          ref={overlap}
          role="group"
          tabIndex={-1}
          aria-labelledby={`${ids}-overlap`}
          className="mt-5 scroll-mt-32 rounded-sm border border-slate px-4 py-4"
        >
          <p id={`${ids}-overlap`} className="font-semibold">
            You already have {many ? "answers" : "an answer"} for some of these
            cases
          </p>
          <OtherAnswers others={others} />
          <p className="mt-3">
            {reader
              ? `Replace ${many ? "them" : "it"}, or say these are different questions.`
              : `Replace ${many ? "them" : "it"}, or give the two different product types.`}
          </p>
          {endsForNew && (
            <p className="mt-1">
              {many ? "One or more of the old ones" : "The old one"} also
              counted for new cases. If you replace {many ? "them" : "it"},
              Shepley will ask at those again.
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-3">
            <Button busy={busy || off} onClick={() => save("replace")}>
              {many ? "Replace them" : "Replace it"}
            </Button>
            {reader && (
              <Button busy={busy || off} onClick={() => save("different")}>
                These are different questions
              </Button>
            )}
          </div>
        </div>
      )}

      {problem && (
        <p role="alert" className="mt-4 text-red">
          {problem}
        </p>
      )}
      <div className="mt-5 flex flex-wrap items-center gap-3">
        <Button
          ref={saveButton}
          type="submit"
          kind="primary"
          busy={busy || off}
          disabled={unready}
        >
          Save answer
        </Button>
        {instead}
      </div>
    </form>
  );
}

/** Words a person must write, with what they are for under them. */
function Words({
  id,
  name,
  value,
  onChange,
  missing,
  note,
}: {
  id: string;
  name: string;
  value: string;
  onChange: (value: string) => void;
  /** What to say while there are none, once a save was tried. */
  missing: string | false;
  note: string;
}) {
  const problem = !value.trim() && missing;
  return (
    <div className={row}>
      <label htmlFor={id} className="text-slate sm:pt-2.5">
        {name}
      </label>
      <div>
        <textarea
          id={id}
          rows={3}
          required
          maxLength={300}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${id}-note`}
          className={`${box} block w-full py-2.5`}
        />
        <p
          id={`${id}-note`}
          className={`mt-1.5 text-sm ${problem ? "text-red" : "text-slate"}`}
        >
          {problem || note}
        </p>
      </div>
    </div>
  );
}

/** A condition that is either any, or what the case itself had. */
function Pick({
  name,
  value,
  options,
  onPick,
}: {
  name: string;
  value: string | null;
  options: [string, string][];
  onPick: (value: string | null) => void;
}) {
  return (
    <label className="flex flex-wrap items-center gap-x-2.5">
      {name}
      <select
        value={value ?? ""}
        onChange={(e) => onPick(e.target.value || null)}
        className={`${box} max-w-full`}
      >
        <option value="">Any</option>
        {options.map(([v, words]) => (
          <option key={v} value={v}>
            {words}
          </option>
        ))}
      </select>
    </label>
  );
}

export const NewTab = () => (
  <span className="sr-only"> (opens in a new tab)</span>
);

export const CaseLinks = ({
  cases,
  newTab = false,
}: {
  cases: { caseId: string; subject: string }[];
  /** Beside a form, whose words would be lost by leaving the page. */
  newTab?: boolean;
}) => (
  <ul className="mb-2">
    {cases.map((c) => (
      <li key={c.caseId}>
        <Link
          href={`/cases/${c.caseId}`}
          prefetch={false}
          target={newTab ? "_blank" : undefined}
          className={link}
        >
          <span className="min-w-0 break-words">
            {caseName(c.subject)}
            {newTab && <NewTab />}
          </span>
        </Link>
      </li>
    ))}
  </ul>
);

/** The answers that stand in the way of another. */
export const OtherAnswers = ({ others }: { others: Other[] }) => (
  <ul className="mt-2 grid gap-3">
    {others.map((o) => (
      <li key={o.id} className="break-words">
        <p className="font-semibold">{o.ruling}</p>
        <p>{o.covers}</p>
        <p className="text-sm text-slate">{o.by}</p>
      </li>
    ))}
  </ul>
);

const SAVED = "Saved. Shepley will use it from now on.";
const TRY_IT = "Run a sample case: this answer should close it by itself.";
/**
 * The same of an answer that new cases do not use, because the policy changed.
 * Before a sample to try it on, samples are all it names.
 */
const Counts = ({
  samples,
  otherCounts,
  otherDays,
  tryIt,
}: NotForNew & { tryIt?: boolean }) => (
  <>
    Saved. It counts for{" "}
    {tryIt
      ? "sample cases."
      : `${samples ? "sample cases and for " : ""}cases opened under the same policy as this one.`}{" "}
    {(otherCounts
      ? "For new cases, the other answer still counts."
      : otherDays) ?? (
      <>
        For new cases, someone has to confirm it on{" "}
        <Link
          href="/answers"
          prefetch={false}
          className="text-carbon underline underline-offset-4 hover:no-underline"
        >
          Answers
        </Link>
        .
      </>
    )}
  </>
);

/** On an ask just approved: whether to answer the next one like it the same way. */
export function SavePanel({
  askId,
  offer,
  next,
  level,
  hold,
}: {
  askId: string;
  offer: Offer;
  next: string | null;
  level: 2 | 3;
  /** The decision is still on its way back, and would lead back here. */
  hold: boolean;
}) {
  const { online, undoing, moveOn } = useDesk();
  const heading = usePanelFocus<HTMLHeadingElement>();
  return (
    <div className="border-t border-line px-4 py-5 sm:px-6">
      <AnswerForm
        from={{ askId }}
        offer={offer}
        title="Use this answer next time?"
        level={level}
        heading={heading}
        off={!online || hold}
        hold={hold || undoing}
        done={({ notForNew, closesNext }) => {
          // The next ask, if there is one, comes before a sample.
          const tryIt = closesNext && !next;
          moveOn(
            next,
            notForNew ? <Counts {...notForNew} tryIt={tryIt} /> : SAVED,
            tryIt ? TRY_IT : undefined,
          );
        }}
        instead={
          <Button busy={hold} onClick={() => moveOn(next, null)}>
            Just this once
          </Button>
        }
      />
    </div>
  );
}

/** A new version of a saved answer. The old one keeps its words and its cases. */
export function EditAnswer({
  id,
  offer,
  seen,
}: {
  id: string;
  offer: Offer;
  /** The state it is shown in. Saving is refused in any other. */
  seen: Seen;
}) {
  const router = useRouter();
  const say = useSay();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <AnswerForm
      from={{ answerId: id, seen }}
      offer={offer}
      title="Edit this answer"
      level={1}
      heading={heading}
      done={({ id: made }) => {
        say(SAVED, `/answers/${made}`);
        router.push(`/answers/${made}`);
      }}
      instead={
        <Link href={`/answers/${id}`} className={link}>
          Cancel
        </Link>
      }
    />
  );
}
