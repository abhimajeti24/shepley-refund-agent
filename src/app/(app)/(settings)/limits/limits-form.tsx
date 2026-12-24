"use client";

import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { most } from "@/gate/bounds";
import type { Limits } from "@/gate/limits";
import { limitChanges, limited, limitNames } from "@/lib/changes";
import { centsIn, plural, shortDollars } from "@/lib/format";
import { ifLost, noReply } from "../../answers/buttons";
import { SignInAgain } from "../sign-in-again";
import {
  type Barred,
  type Preview,
  previewLimitsAction,
  saveLimitsAction,
} from "./actions";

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

/**
 * The limits, for an admin to change. When someone else saves while this is
 * open, it shows what they changed and keeps what was typed here. Nothing is
 * saved over that before it was shown.
 */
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
  /** The limits this form was made from, which a save replaces. */
  const [base, setBase] = useState({ limits, version });
  const [form, setForm] = useState(formOf(limits));
  // Problems show once a save was tried. A line that came when a field is left
  // would move whatever is being pressed below it.
  const [tried, setTried] = useState(false);
  const [found, setFound] = useState<{ of: string; preview: Preview | null }>();
  const [busy, setBusy] = useState(false);
  const [barred, setBarred] = useState<Barred | null>(null);
  /**
   * What came of the last save. `since` are the limits this person last knew, and
   * stays until a save goes through.
   */
  const [came, setCame] = useState<{
    saved?: number;
    problem?: string;
    since?: Limits;
  }>({});
  /** The newest version the message told of while it was in focus. */
  const [told, setTold] = useState(version);
  /** How often a press led to the message. */
  const [asked, setAsked] = useState(0);
  const said = useRef<HTMLDivElement>(null);
  const unready = useBeforeScripts();

  // Someone else saved, however the page came to hear of it. While a save of
  // this form is under way it may be that one, so its reply comes first.
  if (!busy && version > base.version) {
    setBase({ limits, version });
    setForm(merged(form, formOf(base.limits), formOf(limits)));
    setCame({ since: came.since ?? base.limits });
  }

  const values = each(fields, (f) => read(f, form.texts[f]));
  const wrong = fields.filter((f) => values[f] === null);
  const { always } = form;
  const touched =
    fields.some((f) => values[f] !== savedIn(base.limits, f)) ||
    limited.some((a) => always[a] !== base.limits[a].alwaysAsk);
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

  // As text, so the effect runs again only when what it says has changed. The
  // version is in it because the preview compares with the limits in force.
  const lookup =
    touched && !wrong.length
      ? JSON.stringify({ next, version: base.version })
      : null;
  useEffect(() => {
    if (!lookup) return;
    let old = false;
    const wait = setTimeout(async () => {
      const preview = await previewLimitsAction(
        workspace,
        JSON.parse(lookup).next,
      ).catch(ifLost(null));
      if (old) return;
      const no = typeof preview === "string";
      setBarred(no ? preview : null);
      setFound({ of: lookup, preview: no ? null : preview });
    }, 400);
    return () => {
      old = true;
      clearTimeout(wait);
    };
  }, [lookup, workspace]);

  // Pressing Save again leads there again.
  useEffect(() => {
    if (asked) said.current?.focus();
  }, [asked]);
  // What someone else changed comes into view, and the focus stays where it is.
  // Where that is the message itself, this is told, and one line more is shown.
  const { since } = came;
  useEffect(() => {
    const message = said.current;
    if (!since || !message) return;
    if (told !== base.version && message.contains(document.activeElement))
      setTold(base.version);
    else message.scrollIntoView({ block: "nearest" });
  }, [since, base.version, told]);

  async function save() {
    if (busy) return;
    setTried(true);
    if (wrong.length)
      return document.getElementById(`${ids}-${wrong[0]}`)?.focus();
    // The first press after someone else's save shows it, and saves nothing.
    if (since && told !== base.version) return setAsked((n) => n + 1);
    setBusy(true);
    setBarred(null);
    setCame({ since });
    const result = await saveLimitsAction(workspace, next, base.version).catch(
      ifLost({ problem: noReply }),
    );
    setBusy(false);
    if (result !== "ok") {
      if (result === "stale" || result === "elsewhere") setBarred(result);
      else if (result === "changed") setCame({ since: since ?? base.limits });
      else setCame({ ...result, since });
      return setAsked((n) => n + 1);
    }
    const saved = base.version + 1;
    setBase({ limits: next, version: saved });
    // Against what was sent, so whatever was changed since the press stays.
    setForm((now) => merged(now, form, formOf(next)));
    setTried(false);
    setCame({ saved });
  }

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
        save();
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
                  : found?.of !== lookup
                    ? "Checking the last 90 days…"
                    : found.preview
                      ? inWords(found.preview)
                      : "The last 90 days couldn't be checked just now."}
            </output>
            <p className="text-sm text-slate">
              Only the amounts and Always ask are counted here.
            </p>
          </div>
          {(barred || came.problem || since) && (
            <div
              ref={said}
              role="alert"
              tabIndex={-1}
              onFocus={() => setTold(base.version)}
              // In view together with Save, which stands below it.
              className="-mx-2 mt-3 grid scroll-mt-4 scroll-mb-20 gap-3 rounded-sm px-2 py-1"
            >
              {barred === "stale" && (
                <SignInAgain what="limits" path="/limits" newTab />
              )}
              {barred === "elsewhere" && (
                <p className="text-red">
                  You are signed in to another workspace now. Reload the page to
                  see its limits.
                </p>
              )}
              {came.problem && <p className="text-red">{came.problem}</p>}
              {since && (
                <div>
                  <p className="text-red">
                    The limits changed since you opened this page.
                  </p>
                  <ul className="mt-1 list-disc pl-5 tabular-nums">
                    {limitChanges(since, base.limits).map((change) => (
                      <li key={change}>{change}</li>
                    ))}
                  </ul>
                  {touched && !barred && told === base.version && (
                    <p className="mt-1">
                      Your changes are not saved. Save again to keep them.
                    </p>
                  )}
                </div>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button type="submit" kind="primary" busy={busy} disabled={unready}>
              Save limits
            </Button>
            <output>
              {came.saved &&
                `Version ${came.saved} is saved. It holds from now on, for open cases too.`}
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
