// How the front page tells a recorded case. The demo runs in the browser and the
// harder tickets do not, so nothing here needs a script.

// Its type only: the data comes in as a prop, so no script carries it.
import type { ToldRow } from "@/site/demo";

export const inset = "px-4 py-5 sm:px-6";
export const link =
  "inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline";
/** A panel that is as wide as the window on a phone. */
export const panel =
  "-mx-4 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x";

export const longDay = (iso: string) =>
  new Intl.DateTimeFormat("en-GB", {
    dateStyle: "long",
    timeZone: "UTC",
  }).format(new Date(iso));

// A recording can say the same twice, and it never reorders: a row or a line is
// told apart by its place.
export const Rows = ({ rows }: { rows: ToldRow[] }) => (
  <ol className="mt-2 divide-y divide-line text-sm tabular-nums">
    {rows.map((r, i) => (
      // biome-ignore lint/suspicious/noArrayIndexKey: see above
      <li key={i} className="py-1">
        {r.text}
        {r.quote && <> &ldquo;{r.quote}&rdquo;</>}
      </li>
    ))}
  </ol>
);

/** `left`: what the recording holds and this does not show. */
export const Findings = ({
  rows,
  left = "",
}: {
  rows: ToldRow[];
  left?: string;
}) => (
  <details className="mt-1 text-sm">
    <summary className={`cursor-pointer ${link}`}>
      Read what its agents found
    </summary>
    <p className="mt-1 text-slate">
      The agents&rsquo; own words, as recorded.{left}
    </p>
    {rows.map(
      (r, i) =>
        r.details && (
          // biome-ignore lint/suspicious/noArrayIndexKey: see Rows
          <div key={i} className="mt-3 space-y-1">
            <p className="font-semibold">{r.text.replace(/:$/, "")}</p>
            {r.details.map((d, j) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: see Rows
              <p key={j}>{d}</p>
            ))}
          </div>
        ),
    )}
  </details>
);

export const Sent = ({ to, reply }: { to: string; reply: string | null }) => (
  <>
    <p className="mt-3 text-sm text-slate">Sent to {to}</p>
    <blockquote className="mt-1">&ldquo;{reply}&rdquo;</blockquote>
  </>
);
