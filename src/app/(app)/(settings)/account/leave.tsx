"use client";

import { type FormEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Button, buttonLook } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { ifLost, noReply } from "../../answers/buttons";
import { note } from "../setting";
import { SignInAgain } from "../sign-in-again";
import { leaveAction } from "./actions";

/** An admin takes everything along, or deletes it with their account. */
export function Leave({
  userId,
  workspace,
  team,
  installed,
  fresh,
}: {
  /** Whose screen this is. */
  userId: string;
  /** The workspace's name, which has to be typed. */
  workspace: string;
  /** Whether it is on Team. */
  team: boolean;
  /** Whether it is of a store that may still have our app. */
  installed: boolean;
  /** Whether the sign-in is recent enough to delete it. */
  fresh: boolean;
}) {
  const warning = useId();
  return (
    <>
      <p className="mt-2">
        Cases, answers, limits, policy and plan, as one JSON file.
      </p>
      {/* No Link: that is for pages, and would ask for the file ahead. */}
      <a
        href="/api/export"
        download
        className={`mt-4 inline-flex items-center ${buttonLook("secondary")}`}
      >
        Download your data
      </a>
      <h3 className="mt-8 text-lg font-semibold">
        Delete this account and workspace
      </h3>
      <p id={warning} className="mt-2">
        Its orders, cases, answers, keys and settings are deleted, and so is
        your sign-in. Anyone else in the workspace loses it too, and keeps their
        account. {team && "Team ends at once too. "}This can&rsquo;t be undone.
        {installed && " If the app is still in Shopify, remove it there too."}
      </p>
      {fresh ? (
        <DeleteAll userId={userId} workspace={workspace} warning={warning} />
      ) : (
        <div className={`mt-4 py-1 ${note}`}>
          <SignInAgain what="account" />
        </div>
      )}
    </>
  );
}

function DeleteAll({
  userId,
  workspace,
  warning,
}: {
  userId: string;
  workspace: string;
  /** The id of the words that say what it does. */
  warning: string;
}) {
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] =
    useState<Exclude<Awaited<ReturnType<typeof leaveAction>>, "left">>();
  const field = useRef<HTMLInputElement>(null);
  const said = useRef<HTMLDivElement>(null);
  const unready = useBeforeScripts();
  const wrong = refused?.why === "name";

  async function leave(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const typed = field.current?.value ?? "";
    setBusy(true);
    setRefused(undefined);
    const result = await leaveAction(userId, typed).catch(
      ifLost({ problem: noReply }),
    );
    if (result === "left") return window.location.assign("/");
    flushSync(() => {
      setBusy(false);
      setRefused(result);
    });
    (said.current ?? field.current)?.focus();
  }

  return (
    <form className="mt-4" onSubmit={leave}>
      <TextField
        ref={field}
        id="workspace-name"
        label={
          <>
            Type the workspace&rsquo;s name to delete it:{" "}
            {/* Two spaces in it look like one otherwise. */}
            <span className="wrap-anywhere whitespace-pre-wrap">
              {workspace}
            </span>
          </>
        }
        problem={wrong ? refused.problem : undefined}
        readOnly={busy}
        autoComplete="off"
        autoCapitalize="off"
        spellCheck={false}
      />
      {refused && !wrong && (
        <div
          ref={said}
          role="alert"
          tabIndex={-1}
          className="-mx-2 mt-1 rounded-sm px-2 py-1"
        >
          {refused.why === "stale" ? (
            <SignInAgain what="account" />
          ) : (
            <p className="text-red">{refused.problem}</p>
          )}
        </div>
      )}
      <Button
        type="submit"
        kind="danger"
        busy={busy}
        disabled={unready}
        className="mt-4"
        aria-describedby={warning}
      >
        {busy ? "Deleting…" : "Delete everything"}
      </Button>
    </form>
  );
}
