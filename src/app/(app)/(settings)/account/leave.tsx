"use client";

import Link from "next/link";
import { type FormEvent, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { EndedBy } from "@/billing/subscription";
import { Button, buttonLook } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { ifLost, noReply } from "../../answers/buttons";
import { note } from "../setting";
import { SignInAgain } from "../sign-in-again";
import { leaveAction, leaveAloneAction } from "./actions";
import { AskOnceMore } from "./ask-once-more";

const link = "text-carbon underline underline-offset-4 hover:no-underline";

const ONLY_MINE =
  "Only your account and your sign-in are deleted. The workspace stays with all that is in it. Until somebody deletes it, it keeps your name and email address, to show what you decided. This can’t be undone.";

/** What whoever pays for Team has to do before they go. */
const TeamStays = ({
  endedBy,
  admin,
}: {
  endedBy: EndedBy;
  admin: boolean;
}) => (
  <span className="mt-2 block">
    Deleting your account does not end Team, and whoever pays for it can still
    be charged. If that is you,{" "}
    {endedBy === "us" ? (
      <>
        <Link href="/contact" prefetch={false} className={link}>
          ask us
        </Link>{" "}
        to end Team first.
      </>
    ) : admin ? (
      <>
        end Team on the{" "}
        <Link href="/plan" prefetch={false} className={link}>
          Plan page
        </Link>{" "}
        first.
      </>
    ) : (
      "ask an admin to end Team first."
    )}
  </span>
);

/** Someone in the workspace of a store deletes their account, and nothing else. */
export function DeleteMine({
  userId,
  admin,
  endedBy,
  fresh,
}: {
  /** Whose screen this is. */
  userId: string;
  /** Whether they can end Team themselves. */
  admin: boolean;
  /** Who can end Team, while it can still be charged. */
  endedBy: EndedBy | null;
  /** Whether the sign-in is recent enough to delete it. */
  fresh: boolean;
}) {
  const about = (
    <>
      {ONLY_MINE}
      {endedBy && <TeamStays endedBy={endedBy} admin={admin} />}
    </>
  );
  return (
    <>
      <h3 className="mt-6 text-lg font-semibold">Delete my account</h3>
      <div className="mt-2">
        {fresh ? (
          <AskOnceMore
            about={about}
            first="Delete my account"
            keep="Keep my account"
            sure="Delete it"
            busy="Deleting…"
            act={async () => {
              const result = await leaveAloneAction(userId);
              return result !== "left" && result.why === "stale"
                ? { problem: <SignInAgain what="account" /> }
                : result;
            }}
          />
        ) : (
          <>
            <p>{about}</p>
            <div className={`mt-4 py-1 ${note}`}>
              <SignInAgain what="account" />
            </div>
          </>
        )}
      </div>
    </>
  );
}

/** An admin takes everything along, or deletes it with their account. */
export function Leave({
  userId,
  workspace,
  mine,
  endedBy,
  team,
  payments,
  installed,
  fresh,
}: {
  /** Whose screen this is. */
  userId: string;
  /** The workspace's name, which has to be typed. */
  workspace: string;
  /**
   * Whether they can also go alone: not as its last admin. Null in a sample
   * shop, which has nobody else.
   */
  mine: "possible" | "last_admin" | null;
  /** Who can end Team, while it can still be charged. */
  endedBy: EndedBy | null;
  /** Whether it is on Team. */
  team: boolean;
  /** What payments are, by the key in the settings. */
  payments: "test" | "live";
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
      {mine === "possible" && (
        <DeleteMine userId={userId} admin endedBy={endedBy} fresh={fresh} />
      )}
      <h3 className="mt-8 text-lg font-semibold">
        Delete this account and workspace
      </h3>
      {mine === "last_admin" && (
        <p className="mt-2">
          You are the only admin here, so your account can only go together with
          the workspace. If the workspace should stay,{" "}
          <Link href="/contact" prefetch={false} className={link}>
            ask us
          </Link>{" "}
          to invite another admin first.
        </p>
      )}
      <p id={warning} className="mt-2">
        Its orders, cases, answers, keys and settings are deleted, and so is
        your sign-in. Anyone else in the workspace loses it too, and keeps their
        account. {team && "Team ends at once too. "}
        {team && payments === "live" && (
          <>
            Deleting gives no money back by itself, and the cases on{" "}
            <Link href="/refunds" prefetch={false} className={link}>
              Refunds
            </Link>{" "}
            still count.{" "}
          </>
        )}
        This can&rsquo;t be undone.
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
