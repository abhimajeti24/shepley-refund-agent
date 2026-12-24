"use client";

import { type ReactNode, useId, useState } from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { most } from "@/gate/bounds";
import type { Limits } from "@/gate/limits";
import { limitChanges, limited, limitNames } from "@/lib/changes";
import { centsIn, plural, shortDollars } from "@/lib/format";
import { SaveMessage, usePreview, useSaving } from "../use-saving";
import { type Preview, previewLimitsAction, saveLimitsAction } from "./actions";

const amounts = [
  "refund",
  "store_credit",
  "replacement",
  "cancel_order",
] as const;
/** The fields one types in, in the order of the screen. */
const fields = [...amounts, "customer", "day"] as const;
type Field = (typeof fields)[number];
const names: Record<Field, string> = {
  ...limitNames,
  customer: "One customer",
  day: "The whole shop",
};
const list = new Intl.ListFormat("en-GB");

const each = <K extends string, V>(keys: readonly K[], of: (key: K) => V) =>
  Object.fromEntries(keys.map((key) => [key, of(key)])) as Record<K, V>;

/** Cents, or a number of actions. */
const savedIn = ({ volume, ...actions }: Limits, field: Field) =>
  field === "customer"
    ? volume.customerActions90d
    : field === "day"
      ? volume.workspaceDailyCents
      : actions[field].maxCents;
const written = (field: Field, n: number | null) =>
  n === null
    ? ""
    : field === "customer"
      ? String(n)
      : shortDollars(n).replace("$", "");
const mostIn = (field: Field) =>
  field === "customer"
    ? most.customerActions
    : field === "day"
      ? most.dayCents
      : most.actionCents;
/** What a field says, or null when it is nothing that can be saved. */
function read(field: Field, text: string): number | null {
  const n =
    field === "customer"
      ? /^\d{1,3}$/.test(text.trim())
        ? Number(text)
        : null
      : centsIn(text);
  return n !== null && n <= mostIn(field) ? n : null;
}
const problemIn = (field: Field) =>
  field === "customer"
    ? `Use a whole number from 0 to ${mostIn(field)}.`
    : `Use an amount like 42.50, up to ${shortDollars(mostIn(field))}.`;

/** What the form holds: the text of each field, and each "Always ask". */
const formOf = (l: Limits) => ({
  texts: each(fields, (f) => written(f, savedIn(l, f))),
  always: each(limited, (a) => l[a].alwaysAsk),
});
type Form = ReturnType<typeof formOf>;
/** Takes over what is saved now, wherever the form still holds what it did before. */
function merged(form: Form, before: Form, now: Form): Form {
  const taken = <K extends string, V>(
    held: Record<K, V>,
    was: Record<K, V>,
    is: Record<K, V>,
  ) =>
    each(Object.keys(is) as K[], (k) => (held[k] === was[k] ? is[k] : held[k]));
  return {
    texts: taken(form.texts, before.texts, now.texts),
    always: taken(form.always, before.always, now.always),
  };
}
const box =
  "min-h-11 w-full rounded-sm border border-slate bg-paper px-3 text-ink tabular-nums caret-carbon aria-invalid:border-red";
const row =
  "grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8.5rem_10rem] sm:px-6";

/** The limits, for an admin to change. */
export function EditLimits({
  workspace,
  limits,
  version,
}: {
  /** Whose limits these are. */
  workspace: string;
  limits: Limits;
  /** The version these are. */
  version: number;
}) {
  const ids = useId();
  const [form, setForm] = useState(formOf(limits));
  const saving = useSaving({
    workspace,
    value: limits,
    version,
    send: saveLimitsAction,
    takeOver: (before, now) =>
      setForm(merged(form, formOf(before), formOf(now))),
  });
  const { base, tried } = saving;
  const unready = useBeforeScripts();

  const values = each(fields, (f) => read(f, form.texts[f]));
  const wrong = fields.filter((f) => values[f] === null);
  const { always } = form;
  const touched =
    fields.some((f) => values[f] !== savedIn(base.value, f)) ||
    limited.some((a) => always[a] !== base.value[a].alwaysAsk);
  // Limits only while no field is wrong, and nothing is sent before that.
  const next = {
    ...each(amounts, (a) => ({ maxCents: values[a], alwaysAsk: always[a] })),
    return_label: { maxCents: null, alwaysAsk: always.return_label },
    reply_only: { maxCents: null, alwaysAsk: false },
    volume: {
      customerActions90d: values.customer,
      workspaceDailyCents: values.day,
    },
  } as Limits;
  const preview = usePreview(
    saving,
    touched && !wrong.length ? next : null,
    previewLimitsAction,
  );

  const field = (f: Field) => ({
    value: form.texts[f],
    money: f !== "customer",
    problem: tried && values[f] === null ? problemIn(f) : undefined,
    onChange: (text: string) =>
      setForm({ ...form, texts: { ...form.texts, [f]: text } }),
  });
  return (
    <form
      aria-label="Limits"
      noValidate
      className="mt-6"
      onSubmit={(e) => {
        e.preventDefault();
        saving.save(next, wrong.length ? `${ids}-${wrong[0]}` : undefined, () =>
          // Against what was sent, so whatever was changed since the press stays.
          setForm((now) => merged(now, form, formOf(next))),
        );
      }}
    >
      <div className="-mx-4 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x">
        <div className="divide-y divide-line">
          {limited.map((action) => (
            <Row
              key={action}
              name={limitNames[action]}
              note={
                action === "replacement"
                  ? "Counts what was paid for the items"
                  : undefined
              }
              field={action === "return_label" ? null : field(action)}
              id={`${ids}-${action}`}
            >
              <AlwaysAsk
                id={`${ids}-${action}`}
                on={always[action]}
                onSwitch={(on) =>
                  setForm({ ...form, always: { ...always, [action]: on } })
                }
              />
            </Row>
          ))}
        </div>
        <div className="border-t border-line px-4 pt-5 pb-2 sm:px-6">
          <h2 className="font-semibold">When a lot has gone out</h2>
          <p>Once this much has, a person decides, whatever the amount.</p>
        </div>
        <Row
          id={`${ids}-customer`}
          name={names.customer}
          field={field("customer")}
          unit="actions in 90 days"
        />
        <Row
          id={`${ids}-day`}
          name={names.day}
          field={field("day")}
          unit="in a day"
        />
        <div className="mt-2 border-t border-line px-4 py-5 sm:px-6">
          {/* Room for two lines on a phone, whatever it says, so Save stays put. */}
          <div className="min-h-17 sm:min-h-0">
            <output className="block tabular-nums">
              {wrong.length
                ? `Fix ${list.format(wrong.map((f) => names[f]))} to see what this would have meant.`
                : !touched
                  ? "Change a limit to see what it would have meant."
                  : preview === undefined
                    ? "Checking the last 90 days…"
                    : preview
                      ? inWords(preview)
                      : "The last 90 days couldn't be checked just now."}
            </output>
            <p className="text-sm text-slate">
              Only the amounts and Always ask are counted here.
            </p>
          </div>
          <SaveMessage
            what="limits"
            message={saving.message}
            changes={limitChanges}
            touched={touched}
          />
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button
              type="submit"
              kind="primary"
              busy={saving.busy}
              disabled={unready}
            >
              Save limits
            </Button>
            <output>
              {saving.saved &&
                `Version ${saving.saved} is saved. It holds from now on, for open cases too.`}
            </output>
          </div>
        </div>
      </div>
    </form>
  );
}

const inWords = ({ of, more, fewer }: Preview) =>
  of
    ? `In the last 90 days, ${plural(more, "more draft")} would have stopped at a limit, and ${fewer} fewer.`
    : "There are no drafts to compare with yet.";

/** One limit: its name, what is typed, and what stands beside it. */
function Row({
  id,
  name,
  note,
  field,
  unit,
  children,
}: {
  /** Of its field, when it has one. */
  id: string;
  name: string;
  note?: string;
  /** Null for what has no amount. */
  field: {
    value: string;
    money: boolean;
    problem?: string;
    onChange: (text: string) => void;
  } | null;
  /** What the field counts, in words after it. */
  unit?: string;
  children?: ReactNode;
}) {
  const Name = field ? "label" : "span";
  const about = [note && `${id}-note`, field?.problem && `${id}-problem`];
  return (
    <div className={row}>
      <div className={field ? "col-span-2 sm:col-span-1" : ""}>
        <Name id={`${id}-name`} htmlFor={field ? id : undefined}>
          {name}
        </Name>
        {note && (
          <p id={`${id}-note`} className="text-sm text-slate">
            {note}
          </p>
        )}
      </div>
      {field && (
        <div className="relative">
          {field.money && (
            <span
              aria-hidden
              className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate"
            >
              $
            </span>
          )}
          <input
            id={id}
            inputMode={field.money ? "decimal" : "numeric"}
            autoComplete="off"
            value={field.value}
            onChange={(e) => field.onChange(e.target.value)}
            aria-labelledby={unit && `${id}-name ${id}-unit`}
            aria-invalid={field.problem ? true : undefined}
            aria-describedby={about.filter(Boolean).join(" ") || undefined}
            className={`${box} ${field.money ? "pl-7" : ""}`}
          />
        </div>
      )}
      <div className={field ? "" : "sm:col-start-3"}>
        {unit && <span id={`${id}-unit`}>{unit}</span>}
        {children}
      </div>
      {field?.problem && (
        <p
          id={`${id}-problem`}
          className="col-span-2 text-sm text-red sm:col-start-2"
        >
          {field.problem}
        </p>
      )}
    </div>
  );
}

function AlwaysAsk({
  id,
  on,
  onSwitch,
}: {
  id: string;
  on: boolean;
  onSwitch: (on: boolean) => void;
}) {
  return (
    <label className="flex min-h-11 w-fit cursor-pointer items-center gap-x-2.5">
      <input
        type="checkbox"
        checked={on}
        onChange={(e) => onSwitch(e.target.checked)}
        aria-labelledby={`${id}-always ${id}-name`}
        className="size-5 cursor-pointer"
      />
      <span id={`${id}-always`}>Always ask</span>
    </label>
  );
}
