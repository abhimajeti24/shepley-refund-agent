"use client";

import { useId, useState } from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { most } from "@/gate/bounds";
import type { Limits } from "@/gate/limits";
import { limitChanges, limited, limitNames, shopDayNote } from "@/lib/changes";
import { centsIn, plural, shortMoney, signs } from "@/lib/format";
import type { Currency } from "@/shop/store";
import { Row } from "../row";
import { each, taken } from "../setting";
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

/** Cents, or a number of actions. Null for an amount the shop has not set yet. */
function savedIn({ volume, unset, ...actions }: Limits, field: Field) {
  if (field === "customer") return volume.customerActions90d;
  if (unset) return null;
  return field === "day" ? volume.workspaceDailyCents : actions[field].maxCents;
}
const written = (field: Field, n: number | null, currency: Currency) =>
  n === null
    ? ""
    : field === "customer"
      ? String(n)
      : shortMoney(n, currency).replace(signs[currency], "");
function mostIn(field: Field, currency: Currency) {
  const { customerActions, dayCents, actionCents } = most(currency);
  return field === "customer"
    ? customerActions
    : field === "day"
      ? dayCents
      : actionCents;
}
/** What a field says, or null when it is nothing that can be saved. */
function read(field: Field, text: string, currency: Currency): number | null {
  const n =
    field === "customer"
      ? /^\d{1,3}$/.test(text.trim())
        ? Number(text)
        : null
      : centsIn(text, currency);
  return n !== null && n <= mostIn(field, currency) ? n : null;
}
const problemIn = (field: Field, currency: Currency) =>
  field === "customer"
    ? `Use a whole number from 0 to ${mostIn(field, currency)}.`
    : `Use an amount like 42.50, up to ${shortMoney(mostIn(field, currency), currency)}.`;

/** What the form holds: the text of each field, and each "Always ask". */
const formOf = (l: Limits, currency: Currency) => ({
  texts: each(fields, (f) => written(f, savedIn(l, f), currency)),
  always: each(limited, (a) => l[a].alwaysAsk),
});
type Form = ReturnType<typeof formOf>;
/** Takes over what is saved now, wherever the form still holds what it did before. */
const merged = (form: Form, before: Form, now: Form): Form => ({
  texts: taken(form.texts, before.texts, now.texts),
  always: taken(form.always, before.always, now.always),
});

/** The limits, for an admin to change. */
export function EditLimits({
  workspace,
  limits,
  currency,
  version,
}: {
  /** Whose limits these are. */
  workspace: string;
  limits: Limits;
  /** What the shop sells in. The server reads its own when it saves. */
  currency: Currency;
  /** The version these are. */
  version: number;
}) {
  const ids = useId();
  const [form, setForm] = useState(formOf(limits, currency));
  const saving = useSaving({
    workspace,
    value: limits,
    version,
    send: saveLimitsAction,
    takeOver: (before, now) =>
      setForm(merged(form, formOf(before, currency), formOf(now, currency))),
  });
  const { base, tried } = saving;
  const unready = useBeforeScripts();

  const values = each(fields, (f) => read(f, form.texts[f], currency));
  const wrong = fields.filter((f) => values[f] === null);
  const { always } = form;
  /** Its first limits, and what is not right yet is only empty. */
  const toSet = base.value.unset && wrong.every((f) => !form.texts[f].trim());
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
    money: f === "customer" ? null : currency,
    problem: tried && values[f] === null ? problemIn(f, currency) : undefined,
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
          setForm((now) => merged(now, form, formOf(next, currency))),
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
          <p>
            Once this much has, a person decides, whatever the amount. Return
            labels still go out, unless Always ask is on for them.
          </p>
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
          note={shopDayNote}
          field={field("day")}
          unit="in a day"
        />
        <div className="mt-2 border-t border-line px-4 py-5 sm:px-6">
          {/* Room for two lines on a phone, whatever it says, so Save stays put. */}
          <div className="min-h-17 sm:min-h-0">
            <output className="block tabular-nums">
              {wrong.length
                ? toSet
                  ? "Set every amount to see what it would have meant."
                  : `Fix ${list.format(wrong.map((f) => names[f]))} to see what this would have meant.`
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
            changes={(before, after) => limitChanges(before, after, currency)}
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
