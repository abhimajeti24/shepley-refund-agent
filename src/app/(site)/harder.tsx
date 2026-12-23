import { Moss } from "@/components/moss";
import { OpenShop } from "@/components/open-shop";
import { guestLimits } from "@/guest/limits";
import { harder } from "@/site/harder";
import { Section } from "./sections";
import { Findings, inset, longDay, panel, Rows, Sent } from "./told";

/**
 * Section 10. The tickets share a name, so the browser keeps one open at a
 * time, with or without scripts.
 */
export const Harder = () => (
  <Section
    id="harder"
    title="Give it a harder one"
    whole
    lead={`These ${harder.length} tickets are replayed from scored runs, in the same made-up shop. All but the last are the first run of their ticket, so nobody picked a good one. The last was picked because it went wrong.`}
  >
    <div className={`mt-8 divide-y divide-line ${panel}`}>
      {harder.map((h, i) => {
        const { ask, reply, customer, message, rows, costMicros } = h.told;
        return (
          <details key={h.id} name="ticket" open={i === 0}>
            <summary className="flex cursor-pointer flex-wrap items-baseline justify-between gap-x-6 px-4 py-4 sm:px-6">
              <h3 className="text-lg font-semibold text-carbon underline underline-offset-4">
                {h.title}
              </h3>
              <span className={h.right ? "text-slate" : "text-red"}>
                {!h.right
                  ? "Went wrong"
                  : ask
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
              <div className="mt-6 grid gap-x-10 gap-y-6 md:grid-cols-2">
                <div>
                  <p className="font-semibold">New ticket, from {customer}</p>
                  <blockquote className="mt-2">
                    &ldquo;{message}&rdquo;
                  </blockquote>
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
            </div>
          </details>
        );
      })}
    </div>

    <div className="group mt-14 flex flex-col gap-x-10 gap-y-4 sm:flex-row sm:justify-between">
      <div>
        <h3 className="text-xl font-semibold">Or run a shop yourself</h3>
        <p className="mt-2 max-w-prose">
          A guest shop is full of made-up orders, needs no email and is deleted
          after {guestLimits.hours} hours. The agent&rsquo;s answers in it are
          recorded. Everything after them is real: the gate, your decisions and
          what it remembers.
        </p>
        <div className="mt-5 sm:w-64">
          <OpenShop check />
        </div>
      </div>
      {/* Both in one place, so nothing moves. The button says when it is busy.
          Moss stays out of errors. */}
      <div className="grid shrink-0 self-center *:[grid-area:1/1] sm:self-start">
        <div className="group-has-[[aria-disabled],[role=alert]]:invisible">
          <Moss pose="done" size={208} />
        </div>
        <div className="invisible group-has-[[aria-disabled]]:visible">
          <Moss pose="working" size={208} />
        </div>
      </div>
    </div>
  </Section>
);
