"use client";

import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/button";
import { plural } from "@/lib/format";
import type { Seen } from "@/memory/save";
import {
  type Changed,
  confirmAction,
  type Other,
  retireAction,
  wrongAction,
} from "./actions";
import { CaseLinks, OtherAnswers } from "./answer-form";
import { NewestVersion, useSay } from "./said";

const link =
  "inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline";
export const noReply =
  "No reply came back, so this may or may not have gone through. Reload the page to see.";
const lost: Changed = { ok: false, problem: noReply };

/**
 * For `.catch` on a server action: what to make of a lost reply. A redirect also
 * rejects, and is let through, as nothing was lost.
 */
export const ifLost =
  <T,>(instead: T) =>
  (e: unknown) => {
    unstable_rethrow(e);
    return instead;
  };

/** What an approver can do with a saved answer. Opens in place, never over it. */
export function AnswerButtons({
  id,
  review,
  canEdit,
  uses,
  recent,
  seeCases = false,
}: {
  id: string;
  /** What the person sees, when the answer waits to be looked at. */
  review: Seen | null;
  canEdit: boolean;
  uses: number;
  /** The last cases it was used on. */
  recent: { caseId: string; subject: string }[];
  /** Whether its page is still to be opened. */
  seeCases?: boolean;
}) {
  const say = useSay();
  const [open, setOpen] = useState<"stop" | "overlap" | null>(null);
  const [others, setOthers] = useState<Other[]>([]);
  const [busy, setBusy] = useState(false);
  const block = useRef<HTMLDivElement>(null);
  const stop = useRef<HTMLButtonElement>(null);
  const kept = useRef(false);
  const ruling = `ruling-${id}`;

  useEffect(() => {
    if (open) block.current?.focus();
    else if (kept.current) stop.current?.focus();
    kept.current = false;
  }, [open]);

  async function run(change: Promise<Changed>, done: string) {
    setBusy(true);
    const result = await change.catch(ifLost(lost));
    setBusy(false);
    if (!result.ok && result.others?.length) {
      setOthers(result.others);
      return setOpen("overlap");
    }
    setOpen(null);
    if (result.ok) say(done);
    else say(result.problem, undefined, result.newest);
  }

  if (open === "stop")
    return (
      // biome-ignore lint/a11y/useSemanticElements: it takes focus, and is no set of fields.
      <div
        ref={block}
        role="group"
        tabIndex={-1}
        aria-labelledby={`stop-${id}`}
        className="mt-3 rounded-sm border border-slate px-4 py-4"
      >
        <p id={`stop-${id}`} className="font-semibold">
          Stop using this?
        </p>
        {uses ? (
          <>
            <p className="mt-1">
              It was used in {plural(uses, "case")}. What was done there stays.
            </p>
            <CaseLinks cases={recent} />
            {uses > recent.length && (
              <Link href={`/answers/${id}#cases`} className={link}>
                See all {uses}
              </Link>
            )}
          </>
        ) : (
          <p className="mt-1">It hasn&rsquo;t been used on a case yet.</p>
        )}
        <div className="mt-3 flex flex-wrap gap-3">
          <Button
            busy={busy}
            onClick={() =>
              run(
                retireAction(id),
                "Stopped. Cases like these will be asked again.",
              )
            }
          >
            Stop using it
          </Button>
          <Button
            onClick={() => {
              kept.current = true;
              setOpen(null);
            }}
          >
            Keep it
          </Button>
        </div>
      </div>
    );

  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2">
        {review && (
          <Button
            busy={busy}
            aria-describedby={ruling}
            onClick={() =>
              run(
                confirmAction(id, review),
                "Kept. Shepley will use it for another 180 days.",
              )
            }
          >
            Still right
          </Button>
        )}
        {canEdit && (
          <Link
            href={`/answers/${id}?edit=1`}
            prefetch={false}
            aria-describedby={ruling}
            className={link}
          >
            Edit
          </Link>
        )}
        <Button
          ref={stop}
          aria-describedby={ruling}
          onClick={() => setOpen("stop")}
        >
          Stop using
        </Button>
        {seeCases && <SeeCases id={id} />}
      </div>
      {open === "overlap" && (
        // biome-ignore lint/a11y/useSemanticElements: as above.
        <div
          ref={block}
          role="group"
          tabIndex={-1}
          aria-labelledby={`overlap-${id}`}
          className="mt-3 rounded-sm border border-slate px-4 py-4"
        >
          <p id={`overlap-${id}`} className="font-semibold">
            Another answer covers some of the same cases
          </p>
          <OtherAnswers others={others} />
          <p className="mt-3">
            {canEdit
              ? "Edit this one to say which of them holds, or stop using it."
              : "Stop using one of them."}
          </p>
          {canEdit && (
            <Link
              href={`/answers/${id}?edit=1`}
              prefetch={false}
              className={link}
            >
              Edit this one
            </Link>
          )}
        </div>
      )}
    </>
  );
}

export const SeeCases = ({ id }: { id: string }) => (
  <Link
    href={`/answers/${id}#cases`}
    prefetch={false}
    aria-describedby={`ruling-${id}`}
    className={link}
  >
    See cases
  </Link>
);

/** On a case that used an answer: a person says it was wrong there. */
export function WrongHere({
  id,
  caseId,
  stopped,
  stays,
}: {
  id: string;
  caseId: string;
  /** Someone already said so, on this case. */
  stopped: boolean;
  /** What is not taken back, in a sentence. */
  stays: string;
}) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<Changed & { ok: false }>();
  const pressed = useRef(false);
  const said = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (stopped && pressed.current) said.current?.focus();
  }, [stopped]);

  if (stopped)
    return (
      <div className="flex w-full flex-wrap items-center gap-x-4">
        <p ref={said} tabIndex={-1} className="focus:outline-none">
          Stopped. {stays}
        </p>
        <Link href={`/answers/${id}#cases`} className={link}>
          See every case
        </Link>
      </div>
    );
  return (
    <>
      <Button
        busy={busy}
        onClick={async () => {
          setBusy(true);
          setFailed(undefined);
          pressed.current = true;
          const result = await wrongAction(id, caseId).catch(ifLost(lost));
          setBusy(false);
          if (!result.ok) setFailed(result);
        }}
      >
        This was wrong here
      </Button>
      {failed && (
        <p role="alert" className="w-full text-red">
          {failed.problem}
          {failed.newest && <NewestVersion id={failed.newest} />}
        </p>
      )}
    </>
  );
}
