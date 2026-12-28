import type { ReactNode } from "react";
import { signs } from "@/lib/format";
import type { Currency } from "@/shop/store";

export const box =
  "min-h-11 w-full rounded-sm border border-slate bg-paper px-3 text-ink tabular-nums caret-carbon aria-invalid:border-red";
const row =
  "grid grid-cols-[8.5rem_minmax(0,1fr)] items-center gap-x-4 gap-y-1 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_8.5rem_10rem] sm:px-6";

/** One value: its name, what is typed, and what stands beside it. */
export function Row({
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
    /** What an amount is in. Null for a number of something else. */
    money: Currency | null;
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
              {signs[field.money]}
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
