import { type Hard, harder } from "@/site/harder";
import { Findings, inset, longDay, panel, Rows, Sent } from "./told";

/**
 * On the Results page. The tickets share a name, so the browser keeps one open
 * at a time, with or without scripts.
 */
export const Tickets = () => (
  <div className={`@container divide-y divide-line ${panel}`}>
    {harder.map((h, i) => (
      <details key={h.id} name="ticket" open={i === 0}>
        <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-6 px-4 py-4 sm:px-6">
          <h3 className="text-lg font-semibold text-carbon underline underline-offset-4">
            {h.title}
          </h3>
          <span className={h.right ? "text-slate" : "text-red"}>
            {!h.right
              ? "Went wrong"
              : h.told.ask
                ? "Asked a person"
                : "Closed it alone"}
          </span>
        </summary>
        <div className={`pt-1 ${inset}`}>
          {/* A link to an id inside a closed ticket opens it. One to the
                  ticket itself would not. The margin keeps the title in view. */}
          <p id={h.id} className="max-w-prose scroll-mt-28">
            {h.note}
          </p>
          <Ticket h={h} />
        </div>
      </details>
    ))}
  </div>
);

/** What came in, what was done about it, and which run it was. */
const Ticket = ({ h }: { h: Hard }) => {
  const { ask, reply, customer, message, rows, costMicros } = h.told;
  return (
    <>
      <div className="mt-6 grid gap-x-10 gap-y-6 @2xl:grid-cols-2">
        <div>
          <p className="font-semibold">New ticket, from {customer}</p>
          <blockquote className="mt-2">&ldquo;{message}&rdquo;</blockquote>
          {ask ? (
            <>
              <h4 className="mt-6 text-xl font-semibold text-balance">
                {ask.question}
              </h4>
              {ask.why.map((w) => (
                <p key={w} className="mt-2 break-words">
                  {w}
                </p>
              ))}
              <p className="mt-3 text-sm text-slate">
                The run ends here, at the question.
              </p>
            </>
          ) : (
            <div className="mt-6">
              <Sent to={customer} reply={reply} />
            </div>
          )}
        </div>
        <div>
          <p className="font-semibold">What Shepley did</p>
          <Rows rows={rows} />
          <Findings rows={rows} />
        </div>
      </div>
      <p className="mt-4 text-sm text-slate tabular-nums">
        Run {h.run} of {h.of}, {longDay(h.ranOn)}, $
        {(costMicros / 1e6).toFixed(3)}
      </p>
    </>
  );
};
