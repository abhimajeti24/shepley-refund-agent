"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, buttonLook } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { passesOn } from "@/lib/format";
import { ifLost } from "../../answers/buttons";
import { field } from "../../asks/fields";
import { newTicketAction, type Problems } from "./actions";

/** Leads to the form, for who may use it. */
export const NewTicketLink = ({ className = "" }: { className?: string }) => (
  <Link
    href="/cases/new"
    prefetch={false}
    className={`inline-flex items-center ${buttonLook("primary")} ${className}`}
  >
    New ticket
  </Link>
);

/** What came of a press that opened no case, or none that is known of. */
type Wrong = { problems?: Problems; problem?: string };
/** For all that can have failed: a run that did not start is refused for a minute. */
const AGAIN =
  "Something went wrong, and the ticket may be stored already. Wait a minute, then press the button once more. It opens no second case.";

export function NewTicket({
  workspace,
  idempotencyKey,
}: {
  /** The store it is for. */
  workspace: string;
  idempotencyKey: string;
}) {
  const router = useRouter();
  // The first one stays, even if the server renders the page again: every press
  // of this form has to lead to the same case.
  const [key] = useState(idempotencyKey);
  const [busy, setBusy] = useState(false);
  const [{ problems = {}, problem }, setWrong] = useState<Wrong>({});
  const said = useRef<HTMLParagraphElement>(null);
  const unready = useBeforeScripts();

  async function open(form: HTMLFormElement) {
    if (busy) return;
    setBusy(true);
    setWrong({});
    const sent = await newTicketAction(new FormData(form)).catch(
      ifLost("failed" as const),
    );
    // It stays busy until the case is there. In place of this page, so that
    // going back does not lead to a form that was used.
    if (typeof sent === "object" && "caseId" in sent)
      return router.replace(`/cases/${sent.caseId}`);
    flushSync(() => {
      setBusy(false);
      setWrong(sent === "failed" ? { problem: AGAIN } : sent);
    });
    const wrong = form.querySelector<HTMLElement>("[aria-invalid=true]");
    (wrong ?? said.current)?.focus();
  }

  return (
    <form
      aria-label="New ticket"
      noValidate
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        open(e.currentTarget);
      }}
    >
      <input type="hidden" name="workspace" value={workspace} />
      <input type="hidden" name="key" value={key} />
      <TextField
        id="from"
        label="Customer's email"
        hint="Or with the name, as in Mara Lind <mara@example.com>."
        problem={problems.from}
        inputMode="email"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
      />
      <TextField
        id="subject"
        label="Subject"
        hint="Can stay empty."
        problem={problems.subject}
        required={false}
        autoComplete="off"
      />
      <div>
        <label htmlFor="message" className="font-semibold">
          Message
        </label>
        <textarea
          id="message"
          name="message"
          rows={8}
          required
          aria-invalid={problems.message ? true : undefined}
          aria-describedby={`${problems.message ? "message-problem " : ""}message-note`}
          className={`mt-1.5 ${field}`}
        />
        {problems.message && (
          <p
            id="message-problem"
            role="alert"
            className="mt-1.5 text-sm text-red"
          >
            {problems.message}
          </p>
        )}
        <p id="message-note" className="mt-1.5 text-sm text-slate">
          {passesOn.typed}
        </p>
      </div>
      {problem && (
        <p ref={said} role="alert" tabIndex={-1} className="text-red">
          {problem}
        </p>
      )}
      <Button
        type="submit"
        kind="primary"
        busy={busy}
        disabled={unready}
        className="justify-self-start"
      >
        {busy ? "Opening…" : "Open a case"}
      </Button>
    </form>
  );
}
