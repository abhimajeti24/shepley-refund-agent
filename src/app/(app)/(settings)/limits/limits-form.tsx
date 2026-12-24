"use client";

import { type ReactNode, useEffect, useId, useState } from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { most } from "@/gate/bounds";
import type { Limits } from "@/gate/limits";
import { limitChanges, limited, limitNames } from "@/lib/changes";
import { centsIn, plural, shortDollars } from "@/lib/format";
import { ifLost, noReply } from "../../answers/buttons";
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

const textsOf = (l: Limits) => each(fields, (f) => written(f, savedIn(l, f)));
const switchesOf = (l: Limits) => each(limited, (a) => l[a].alwaysAsk);
/** Takes over what is saved now wherever nobody changed anything. */
const merged = <K extends string, V>(
  form: Record<K, V>,
  before: Record<K, V>,
  now: Record<K, V>,
) =>
  each(Object.keys(now) as K[], (k) =>
    form[k] === before[k] ? now[k] : form[k],
  );

const box =
  "min-h-11 w-full rounded-sm border border-slate bg-paper px-3 text-ink tabular-nums caret-carbon aria-invalid:border-red";
const row =
  "grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8.5rem_10rem] sm:px-6";

/**
 * The limits, for an admin to change. Saving is refused when someone else saved
 * since this page was read. Then it shows what they changed, and keeps what was
 * typed here.
 */
export function EditLimits({
  limits,
  version,
}: {
  limits: Limits;
  /** The version these are. */
  version: number;
}) {
  const ids = useId();
  const [from, setFrom] = useState({ limits, version });
  const [texts, setTexts] = useState(textsOf(limits));
  const [always, setAlways] = useState(switchesOf(limits));
  /** The fields whose problem is shown: those one has left, or tried to save. */
  const [checked, setChecked] = useState<Field[]>([]);
  const [found, setFound] = useState<{ of: string; preview: Preview | null }>();
  const [busy, setBusy] = useState(false);
  /** What came of the last save, and the limits it was made from. */
  const [came, setCame] = useState<{ problem: string | null; from: Limits }>();
  const unready = useBeforeScripts();

  // A newer version came in, by a save here or by someone else's.
  if (from.version !== version) {
    setFrom({ limits, version });
    setTexts(merged(texts, textsOf(from.limits), textsOf(limits)));
    setAlways(merged(always, switchesOf(from.limits), switchesOf(limits)));
  }

  const values = each(fields, (f) => read(f, texts[f]));
  const wrong = fields.filter((f) => values[f] === null);
  const touched =
    fields.some((f) => values[f] !== savedIn(limits, f)) ||
    limited.some((a) => always[a] !== limits[a].alwaysAsk);
  const next = {
    ...each(amounts, (a) => ({ maxCents: values[a], alwaysAsk: always[a] })),
    return_label: { maxCents: null, alwaysAsk: always.return_label },
    reply_only: { maxCents: null, alwaysAsk: false },
    volume: {
      customerActions90d: values.customer,
      workspaceDailyCents: values.day,
    },
  };

  // As text, so the effect runs again only when what it says has changed.
  const lookup = touched && !wrong.length ? JSON.stringify(next) : null;
  useEffect(() => {
    if (!lookup) return;
    let old = false;
    const wait = setTimeout(async () => {
      const preview = await previewLimitsAction(JSON.parse(lookup)).catch(
        ifLost(null),
      );
      if (!old) setFound({ of: lookup, preview });
    }, 400);
    return () => {
      old = true;
      clearTimeout(wait);
    };
  }, [lookup]);

  async function save() {
    if (busy) return;
    setCame(undefined);
    setChecked([...fields]);
    if (wrong.length)
      return document.getElementById(`${ids}-${wrong[0]}`)?.focus();
    setBusy(true);
    const result = await saveLimitsAction(next, version).catch(
      ifLost({ ok: false as const, problem: noReply }),
    );
    setBusy(false);
    setCame({ problem: result.ok ? null : result.problem, from: limits });
    // Written as the saved ones are. What was typed since the press stays.
    if (result.ok)
      setTexts((now) =>
        each(fields, (f) =>
          now[f] === texts[f] ? written(f, values[f]) : now[f],
        ),
      );
  }

  const field = (f: Field) => ({
    value: texts[f],
    money: f !== "customer",
    problem:
      checked.includes(f) && values[f] === null ? problemIn(f) : undefined,
    onChange: (text: string) => setTexts({ ...texts, [f]: text }),
    onLeave: () => setChecked([...checked, f]),
  });
  const newer = came?.problem ? limitChanges(came.from, limits) : [];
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
                onSwitch={(on) => setAlways({ ...always, [action]: on })}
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
          name="One customer"
          field={field("customer")}
          unit="actions in 90 days"
        />
        <Row
          id={`${ids}-day`}
          name="The whole shop"
          field={field("day")}
          unit="in a day"
        />
        <div className="mt-2 border-t border-line px-4 py-5 sm:px-6">
          <output className="block tabular-nums">
            {wrong.length
              ? "Fix the fields above to see what this would have meant."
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
          {came?.problem && (
            <div role="alert" className="mt-4 text-red">
              <p>{came.problem}</p>
              {newer.length > 0 && (
                <ul className="mt-1 list-disc pl-5 text-ink tabular-nums">
                  {newer.map((change) => (
                    <li key={change}>{change}</li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
            <Button
              type="submit"
              kind="primary"
              busy={busy}
              disabled={unready}
              // A press leaves the field first. Its problem would then appear and
              // move this button away from under the pointer.
              onMouseDown={(e) => e.preventDefault()}
            >
              Save limits
            </Button>
            <output>
              {came?.problem === null &&
                !touched &&
                "Saved. They hold from now on, for open cases too."}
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
    onLeave: () => void;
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
            onBlur={field.onLeave}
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
