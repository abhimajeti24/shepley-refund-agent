"use client";

import { useId, useState } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { dayCounts, dayNames, ownNumber, policyChanges } from "@/lib/changes";
import { plural } from "@/lib/format";
import { clauseProblem, most, oneLine } from "@/shop/clause";
import type { Days } from "@/shop/policy";
import type { PolicyDraft } from "@/shop/policy-save";
import { box, Row } from "../row";
import { each, taken } from "../setting";
import { SaveMessage, usePreview, useSaving } from "../use-saving";
import { type Stops, savePolicyAction, whatStopsAction } from "./actions";

/** Where each day count stands in the policy, and from when it counts. */
const about: Record<keyof Days, { note: string; unit: string }> = {
  returnDays: { note: "Clauses 2.1 and 2.2", unit: "days from delivery" },
  reportDays: { note: "Clause 4.2", unit: "days from ordering" },
  lostAfterDays: { note: "Clause 5.1", unit: "days overdue" },
  priceClaimDays: { note: "Clause 7.1", unit: "days from ordering" },
};
const list = new Intl.ListFormat("en-GB");

/** What a field says, or null when it is no such number of days. */
function daysIn(text: string): number | null {
  const n = /^\d{1,3}$/.test(text.trim()) ? Number(text) : 0;
  return n >= 1 && n <= most.days ? n : null;
}

/** A clause in the form. Its key stays with it, whatever is typed or removed. */
type Own = { key: number; text: string };
type Form = {
  days: Record<keyof Days, string>;
  own: Own[];
  /** Someone else saved other clauses, and these stayed. */
  stayed: boolean;
};
const newKey = (own: Own[]) => Math.max(-1, ...own.map((o) => o.key)) + 1;
/** These clauses in the places of the ones the form has. */
const inPlaceOf = (own: Own[], clauses: string[]): Own[] =>
  clauses.map((text, i) => ({ key: own[i]?.key ?? newKey(own) + i, text }));
const cleaned = (own: Own[]) => own.map((o) => oneLine(o.text));
const same = (some: string[], others: string[]) =>
  JSON.stringify(some) === JSON.stringify(others);
const written = (days: Days) => each(dayCounts, (d) => String(days[d]));

/**
 * The day counts and the shop's own clauses, for an admin to change. When someone
 * else saves clauses, the ones typed here stay, if any were.
 */
export function EditPolicy({
  workspace,
  policy,
  version,
}: {
  /** Whose policy this is. */
  workspace: string;
  policy: PolicyDraft;
  /** The version this is. */
  version: number;
}) {
  const ids = useId();
  const [form, setForm] = useState<Form>({
    days: written(policy.days),
    own: inPlaceOf([], policy.clauses),
    stayed: false,
  });
  const saving = useSaving({
    workspace,
    value: policy,
    version,
    send: savePolicyAction,
    takeOver: (before, now) => {
      const days = taken(form.days, written(before.days), written(now.days));
      // Where they changed no clause, the fields keep even a space just typed.
      if (same(before.clauses, now.clauses)) return setForm({ ...form, days });
      const stayed = !same(cleaned(form.own), before.clauses);
      const own = stayed ? form.own : inPlaceOf(form.own, now.clauses);
      setForm({ days, own, stayed });
    },
  });
  const { tried } = saving;
  const unready = useBeforeScripts();

  const days = each(dayCounts, (d) => daysIn(form.days[d]));
  const clauses = cleaned(form.own);
  const wrong = [
    ...dayCounts
      .filter((d) => days[d] === null)
      .map((d) => ({ id: `${ids}-${d}`, name: dayNames[d] })),
    ...form.own.flatMap((o, i) =>
      clauseProblem(clauses[i])
        ? { id: `${ids}-${o.key}`, name: `clause ${ownNumber(i)}` }
        : [],
    ),
  ];
  // A policy only while no field is wrong, and nothing is sent before that.
  const next = { days, clauses } as PolicyDraft;
  const touched =
    wrong.length > 0 || policyChanges(saving.base.value, next).length > 0;
  const stops = usePreview(
    saving,
    touched && !wrong.length ? next : null,
    whatStopsAction,
  );

  /** Changes the clauses, and moves the focus to where the next word goes. */
  function change(own: Own[], focus: string) {
    flushSync(() => setForm({ ...form, own }));
    document.getElementById(focus)?.focus();
  }
  function save() {
    saving.save(next, wrong[0]?.id, () =>
      // Against what was sent, so whatever was changed since the press stays.
      setForm((now) => ({
        days: taken(now.days, form.days, written(next.days)),
        own: now.own.map((o) =>
          form.own.some((sent) => sent.key === o.key && sent.text === o.text)
            ? { ...o, text: oneLine(o.text) }
            : o,
        ),
        stayed: false,
      })),
    );
  }

  return (
    <form
      aria-label="Policy"
      noValidate
      className="mt-3 -mx-4 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <div className="px-4 pt-5 pb-2 sm:px-6">
        <h3 className="font-semibold">Day counts</h3>
        <p className="mt-1">
          The wording of parts 1 to 7 is fixed. Shepley&rsquo;s own checks are
          written against it, and other words would say one thing while the
          checks do another.
        </p>
      </div>
      <div className="divide-y divide-line">
        {dayCounts.map((d) => (
          <Row
            key={d}
            id={`${ids}-${d}`}
            name={dayNames[d]}
            note={about[d].note}
            unit={about[d].unit}
            field={{
              value: form.days[d],
              money: false,
              problem:
                tried && days[d] === null
                  ? `Use a whole number from 1 to ${most.days}.`
                  : undefined,
              onChange: (text) =>
                setForm({ ...form, days: { ...form.days, [d]: text } }),
            }}
          />
        ))}
      </div>
      <div className="border-t border-line px-4 py-5 sm:px-6">
        <h3 className="font-semibold">Your own clauses</h3>
        <p className="mt-1">
          Shepley can answer a customer from these. It never moves money or
          goods on them alone: a person is asked.
        </p>
        <p className="mt-1">
          If a draft follows your clause but names another, Shepley cannot see
          that.
        </p>
        <p id={`${ids}-hint`} className="mt-1 text-sm text-slate">
          Up to {most.clauses} clauses of {most.characters} characters. Each is
          one line, so a line break becomes a space.
        </p>
        {form.own.length > 0 && (
          <ul className="mt-4 grid gap-4">
            {form.own.map((o, i) => (
              <Clause
                key={o.key}
                id={`${ids}-${o.key}`}
                number={ownNumber(i)}
                hint={`${ids}-hint`}
                text={o.text}
                problem={tried ? clauseProblem(clauses[i]) : null}
                onChange={(text) =>
                  setForm({
                    ...form,
                    own: form.own.map((other) =>
                      other === o ? { ...o, text } : other,
                    ),
                  })
                }
                onRemove={() =>
                  change(
                    form.own.filter((other) => other !== o),
                    `${ids}-${form.own[i + 1]?.key ?? "add"}`,
                  )
                }
              />
            ))}
          </ul>
        )}
        {form.own.length < most.clauses && (
          <Button
            id={`${ids}-add`}
            className="mt-4"
            disabled={unready}
            onClick={() => {
              const key = newKey(form.own);
              change([...form.own, { key, text: "" }], `${ids}-${key}`);
            }}
          >
            Add a clause
          </Button>
        )}
      </div>
      <div className="border-t border-line px-4 py-5 sm:px-6">
        {/* Room for two lines on a phone. Few answers are longer, so Save stays put. */}
        <div className="min-h-22 sm:min-h-0">
          <output className="block tabular-nums">
            {wrong.length
              ? `Fix ${list.format(wrong.map((w) => w.name))} to see what this stops.`
              : !touched
                ? "Change something to see which saved answers stop."
                : stops === undefined
                  ? "Checking your saved answers…"
                  : stops
                    ? inWords(stops)
                    : "Your saved answers couldn't be checked just now."}
          </output>
          <p className="text-sm text-slate">
            Cases that are already open keep the policy they started with.
          </p>
        </div>
        <SaveMessage
          what="policy"
          message={saving.message}
          changes={policyChanges}
          touched={touched}
          undoes={
            form.stayed && !same(clauses, saving.base.value.clauses)
              ? "Saving puts your clauses in place of theirs."
              : undefined
          }
        />
        <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
          <Button
            type="submit"
            kind="primary"
            busy={saving.busy}
            disabled={unready}
          >
            Save policy
          </Button>
          <output>
            {saving.saved &&
              `Version ${saving.saved} is saved. New cases take it.`}
          </output>
        </div>
      </div>
    </form>
  );
}

function inWords({ answers, forGood }: Stops) {
  if (!answers) return "No saved answer stops.";
  const one = answers === 1;
  const all = forGood === answers;
  const stop = `${plural(answers, "saved answer")} ${one ? "stops" : "stop"} for cases under the new policy`;
  const confirm = `until someone confirms ${one ? "it" : "them"}`;
  const late = `about late parcels and cannot be confirmed. Shepley will ask again.`;
  if (!forGood) return `${stop} ${confirm}.`;
  if (all) return `${stop}. ${one ? "It is" : "They are"} ${late}`;
  return `${stop} ${confirm}. ${forGood} of them ${forGood === 1 ? "is" : "are"} ${late}`;
}

/** One of the shop's own clauses. */
function Clause({
  id,
  number,
  hint,
  text,
  problem,
  onChange,
  onRemove,
}: {
  id: string;
  number: string;
  /** The id of what says how a clause is written. */
  hint: string;
  text: string;
  problem: string | null;
  onChange: (text: string) => void;
  onRemove: () => void;
}) {
  return (
    <li className="grid grid-cols-1 gap-x-4 gap-y-1 sm:grid-cols-[2.25rem_minmax(0,1fr)_auto]">
      <label htmlFor={id} className="tabular-nums sm:pt-2.5">
        <span className="sm:sr-only">Clause </span>
        {number}
      </label>
      <div>
        <textarea
          id={id}
          rows={3}
          value={text}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={problem ? `${id}-problem` : hint}
          className={`${box} block min-h-24 field-sizing-content py-2.5`}
        />
        {problem && (
          <p id={`${id}-problem`} className="mt-1 text-sm text-red">
            {problem}
          </p>
        )}
      </div>
      <div>
        <Button kind="quiet" onClick={onRemove}>
          Remove<span className="sr-only"> clause {number}</span>
        </Button>
      </div>
    </li>
  );
}
