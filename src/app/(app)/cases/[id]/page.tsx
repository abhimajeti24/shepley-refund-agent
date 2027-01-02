import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { copyToShow } from "@/asks/fresh";
import { pageMember } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { CopyText } from "@/components/copy-text";
import { withWorkspace } from "@/db/client";
import { day } from "@/lib/format";
import { builtIn } from "@/shop/policy";
import { WrongHere } from "../../answers/buttons";
import { cost, StateWord } from "../state";
import { Blanked, First, whatIsLeft } from "./blanked";
import { Live } from "./live";
import { story } from "./story";

export const metadata: Metadata = { title: "Case" };

const clock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  timeZone: "UTC",
});
const link = "text-carbon underline underline-offset-4 hover:no-underline";

/** Its dot on the line: pink what was remembered, canary where it asked. */
const markOf = ({ mark, used }: { mark?: string; used?: unknown }) =>
  used
    ? "bg-pink"
    : mark === "asked"
      ? "bg-canary"
      : mark === "person"
        ? "bg-ink"
        : mark === "done"
          ? "bg-green"
          : "scale-75 bg-edge";

export default async function CasePage({ params }: PageProps<"/cases/[id]">) {
  const { id } = await params;
  if (!/^[\w-]{1,80}$/.test(id)) notFound();
  const member = await pageMember(`/cases/${id}`);
  const all = (
    <Link
      href="/cases"
      prefetch={false}
      className={`inline-flex min-h-11 items-center ${link}`}
    >
      All cases
    </Link>
  );
  const read = (noCopy = false) =>
    withWorkspace(member.workspaceId, async (tx) => {
      const left = await whatIsLeft(tx, id, member);
      return { left, c: left ? null : await story(tx, id, member, noCopy) };
    });
  let { left, c } = await read();
  // Somebody is about to do it by hand. What they said didn't go out can have
  // gone out since.
  if (c?.over) {
    const ended = await copyToShow(member.workspaceId, id);
    ({ left, c } = await read(ended === "down" || ended === "gone"));
  }
  if (left)
    return (
      <>
        {all}
        <Blanked left={left} />
      </>
    );
  if (!c) notFound();
  const approver = hasRole(member.role, "approver");
  const running =
    c.state === "working" ||
    c.state === "executing" ||
    // Parked, with the question about to be put.
    (c.state === "waiting" && !c.openAskId);
  const ownPolicy = c.policyVersion !== builtIn.policyVersion;
  const ownLimits = c.limitsVersion !== builtIn.limitsVersion;

  return (
    <>
      {all}
      <h1 className="mt-2 text-2xl font-semibold break-words">{c.subject}</h1>
      <p className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-slate">
        <span>{c.customer ?? c.fromEmail}</span>
        <span className="text-ink">
          <StateWord state={c.state} />
        </span>
        <span className="tabular-nums">
          Started {day(c.createdAt)}, {clock.format(c.createdAt)} UTC
        </span>
        <span className="tabular-nums">Model cost {cost(c.total)}</span>
      </p>
      {running && (
        <p className="mt-4 text-slate">
          <Live />
          Running. This page updates by itself while you use it.
        </p>
      )}
      {c.state === "waiting" && c.openAskId && (
        <p className="mt-4">
          Waiting on a person.{" "}
          <Link href={`/asks/${c.openAskId}`} prefetch={false} className={link}>
            Open the question
          </Link>
        </p>
      )}
      <First first={c.left} />
      <div className="mt-8 grid gap-x-12 gap-y-8 xl:grid-cols-[minmax(0,1fr)_17rem]">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold">What happened</h2>
          <ol aria-label="What happened" className="sheet mt-3 py-2">
            {c.entries.map((e, i) => (
              // Entries have no id of their own and never reorder.
              <li
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={i}
                className={`relative py-2.5 pr-4 pl-11 break-words before:absolute before:top-0 before:bottom-0 before:left-5.25 before:w-px before:bg-line first:before:top-5 last:before:bottom-auto last:before:h-5 sm:pr-5 sm:pl-13 sm:before:left-6.25 ${
                  e.mark || e.used ? "font-semibold" : ""
                }`}
              >
                <span
                  aria-hidden
                  className={`absolute top-4 left-4 size-3 rounded-full ring-4 ring-paper sm:left-5 ${markOf(e)}`}
                />
                <div className="flex gap-x-4">
                  <span className="min-w-0 flex-1">
                    {/* Pink is for what was remembered. */}
                    {e.used ? (
                      <mark className="rounded-sm bg-pink box-decoration-clone px-1.5 py-0.5 text-on-fill">
                        {e.text}
                      </mark>
                    ) : (
                      e.text
                    )}
                  </span>
                  {e.cost && (
                    <span className="shrink-0 font-normal text-slate tabular-nums">
                      {e.cost}
                    </span>
                  )}
                  <time
                    dateTime={e.at.toISOString()}
                    className="shrink-0 font-normal text-slate tabular-nums"
                  >
                    {clock.format(e.at)}
                  </time>
                </div>
                {/* Under the row at full width, so a phone does not squeeze it. */}
                {e.quote && (
                  <blockquote className="mt-2 max-w-prose rounded-sm bg-sheet px-3 py-2 font-normal whitespace-pre-wrap">
                    {e.quote}
                  </blockquote>
                )}
                {e.reply && e.quote && (
                  <CopyText text={e.quote} name="Copy reply" />
                )}
                {e.used && (
                  <div className="mt-1 flex flex-wrap items-center gap-x-5 gap-y-1 font-normal">
                    <Link
                      href={`/answers/${e.used.id}`}
                      prefetch={false}
                      className={`inline-flex min-h-11 items-center ${link}`}
                    >
                      {e.used.by}
                    </Link>
                    {e.used.now === "stopped" ? (
                      <p className="w-full">
                        {e.used.newest ? (
                          <>
                            This answer was edited since.{" "}
                            <Link
                              href={`/answers/${e.used.newest}`}
                              prefetch={false}
                              className={link}
                            >
                              Open the newest version
                            </Link>
                          </>
                        ) : (
                          "This answer is no longer used."
                        )}
                      </p>
                    ) : (
                      (approver || e.used.now === "wrong_here") && (
                        <WrongHere
                          id={e.used.id}
                          caseId={id}
                          stopped={e.used.now === "wrong_here"}
                          stays={c.stays}
                        />
                      )
                    )}
                  </div>
                )}
                {!!e.details?.length && (
                  // Not a list: the timeline's list items are its rows.
                  <div className="mt-1 max-w-prose space-y-1 text-sm font-normal text-slate">
                    {e.details.map((d, n) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: recorded, never reordered
                      <p key={n}>{d}</p>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ol>
        </div>
        {(ownPolicy || ownLimits || c.replay) && (
          <section aria-labelledby="about" className="text-slate">
            <h2 id="about" className="font-semibold text-ink">
              About this case
            </h2>
            <div className="mt-2 grid gap-y-3">
              {(ownPolicy || ownLimits) && (
                <p className="max-w-prose">
                  Opened under{" "}
                  {ownPolicy
                    ? `this shop's policy, version ${c.policyVersion}, and `
                    : "the built-in policy and "}
                  {ownLimits
                    ? `${ownPolicy ? "its" : "this shop's"} limits, version ${c.limitsVersion}`
                    : "the built-in limits"}
                  . The published results were measured with the built-in ones.
                </p>
              )}
              {c.replay && (
                <p className="max-w-prose">
                  {c.replay.recordedOn
                    ? `Replayed from a real crew run on ${day(new Date(c.replay.recordedOn))}. The order number and dates are this sample's. The cost shown is the recorded run's: playing it back spends nothing.`
                    : "Sample case. The model's answers are scripted, not from a real run. The gate, the question and the refund are real."}
                  {c.declined &&
                    c.replay.afterNo &&
                    ` What the crew did after your no is recorded too, for the reason “${c.replay.afterNo.reason}”. It did not read yours.`}
                </p>
              )}
            </div>
          </section>
        )}
      </div>
    </>
  );
}
