import { typed } from "@/asks/limits";
import { currencyNames, signs } from "@/lib/format";
import type { Currency } from "@/shop/store";

export const field =
  "block min-h-11 w-full rounded-sm border border-slate bg-paper px-3 py-2.5 text-ink aria-invalid:border-red";

/** What is wrong with a field, beside it. The field names it by `${id}-problem`. */
export const Problem = ({ of, text }: { of: string; text?: string }) =>
  text ? (
    <p id={`${of}-problem`} className="mt-1 text-red">
      {text}
    </p>
  ) : null;

/**
 * What an amount is typed in: a sign in front, and in words for who does not see
 * it. The field names the words by `${of}-currency`.
 */
export const Sign = ({ of, currency }: { of: string; currency: Currency }) => (
  <>
    <span
      aria-hidden
      className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-slate"
    >
      {signs[currency]}
    </span>
    <span id={`${of}-currency`} hidden>
      In {currencyNames[currency]}.
    </span>
  </>
);

export function AmountField({
  id,
  currency,
  value,
  problem,
  onChange,
}: {
  id: string;
  currency: Currency;
  value: string;
  problem?: string;
  onChange: (text: string) => void;
}) {
  return (
    <div>
      <label htmlFor={id} className="block">
        Amount
      </label>
      <div className="relative mt-1">
        <Sign of={id} currency={currency} />
        <input
          id={id}
          inputMode="decimal"
          autoComplete="off"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={problem ? true : undefined}
          aria-describedby={`${id}-currency${problem ? ` ${id}-problem` : ""}`}
          className={`${field} pl-7 tabular-nums`}
        />
      </div>
      <Problem of={id} text={problem} />
    </div>
  );
}

export function ReplyField({
  id,
  value,
  problem,
  note,
  onChange,
}: {
  id: string;
  value: string;
  problem?: string;
  /** What becomes of the reply, where that needs saying. */
  note?: string | null;
  onChange: (text: string) => void;
}) {
  const about = [problem && `${id}-problem`, note && `${id}-note`];
  return (
    <div>
      <label htmlFor={id} className="block">
        Reply
      </label>
      <textarea
        id={id}
        rows={5}
        maxLength={typed.reply}
        className={`mt-1 ${field}`}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={problem ? true : undefined}
        aria-describedby={about.filter(Boolean).join(" ") || undefined}
      />
      <Problem of={id} text={problem} />
      <Full text={value} most={typed.reply} />
      {note && (
        <p id={`${id}-note`} className="mt-1 text-sm text-slate">
          {note}
        </p>
      )}
    </div>
  );
}

/**
 * Under a text field once it holds all it can: a longer paste is cut without a
 * word, and a reply goes to a customer.
 */
export function Full({ text, most }: { text: string; most: number }) {
  return (
    <output className="mt-1 block text-red empty:mt-0">
      {text.length >= most &&
        `That's the most this holds: ${most.toLocaleString("en-US")} characters. Check that the end is there.`}
    </output>
  );
}
