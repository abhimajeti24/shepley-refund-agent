"use client";

import { useOptimistic, useState, useTransition } from "react";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { ifLost, noReply } from "../../answers/buttons";
import { askMailAction } from "./actions";

/** Whether this person gets a mail when a case waits. Saved at the press. */
export function AskMail({
  userId,
  on,
  note,
}: {
  /** Whose switch this is. */
  userId: string;
  /** What is saved. */
  on: boolean;
  /** The id of the words that say more about it. */
  note: string;
}) {
  // What was pressed shows only while it is saved. Then it is what the page
  // says, which comes new with the reply, or stays when nothing was saved.
  const [shown, setShown] = useOptimistic(on);
  const [saving, startSaving] = useTransition();
  const [message, setMessage] = useState({ text: "", bad: false });
  const unready = useBeforeScripts();

  function press(next: boolean) {
    if (saving) return;
    startSaving(async () => {
      setShown(next);
      const failed = await askMailAction(userId, next).catch(
        ifLost({ problem: noReply }),
      );
      setMessage({ text: failed?.problem ?? "Saved.", bad: !!failed });
    });
  }

  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-4">
      <label className="flex min-h-11 w-fit cursor-pointer items-center gap-x-2.5 has-disabled:cursor-default has-aria-disabled:cursor-default">
        <input
          type="checkbox"
          checked={shown}
          disabled={unready}
          // Held, but still in focus, so keyboard users keep their place.
          aria-disabled={saving || undefined}
          onChange={(e) => press(e.target.checked)}
          aria-describedby={note}
          className="size-5 cursor-pointer disabled:cursor-default aria-disabled:cursor-default"
        />
        Mail me when a case waits
      </label>
      <output className={message.bad && !saving ? "mb-2 text-red" : ""}>
        {saving ? "Saving…" : message.text}
      </output>
    </div>
  );
}
