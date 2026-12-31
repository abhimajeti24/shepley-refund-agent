"use client";

import Link from "next/link";
import { type ReactNode, useRef, useState } from "react";
import type { EndedBy } from "@/billing/subscription";
import { ifLost, noReply } from "../../answers/buttons";
import { AskOnceMore } from "../account/ask-once-more";
import { SignInAgain } from "../sign-in-again";
import { removeAction } from "./actions";

const link = "text-carbon underline underline-offset-4 hover:no-underline";
/** What was not done, and why. */
const refused: Record<string, ReactNode> = {
  stale: <SignInAgain what="people" />,
  elsewhere:
    "You are signed in to another workspace now. Reload the page to see its people.",
  forbidden: "Only an admin can remove somebody.",
  last_admin: "This is the only admin, so nobody was removed.",
  failed: "Something went wrong. Try again.",
  lost: noReply,
};

/** What an admin has to know of Team before they remove whoever may pay for it. */
const TeamStays = ({
  endedBy,
  startsAgain,
}: {
  endedBy: EndedBy;
  startsAgain: boolean;
}) => (
  <span className="mt-2 block">
    Removing them does not end Team. If they pay for it, they can still be
    charged.{" "}
    {endedBy === "us" ? (
      <>
        <Link href="/contact" prefetch={false} className={link}>
          Ask us
        </Link>{" "}
        to end Team first.
      </>
    ) : (
      <>
        End Team on the{" "}
        <Link href="/plan" prefetch={false} className={link}>
          Plan page
        </Link>{" "}
        first.
      </>
    )}
    {startsAgain &&
      " Once Team is over, it can be started again with another way to pay."}
  </span>
);

/** Who is in the workspace, with a button for an admin to take somebody out. */
export function PeopleList({
  workspace,
  me,
  canRemove,
  endedBy,
  startsAgain,
  people,
}: {
  /** Whose people these are. */
  workspace: string;
  /** The id of whoever looks. */
  me: string;
  canRemove: boolean;
  /** Who can end Team, while whoever pays for it can still be charged. */
  endedBy: EndedBy | null;
  /** Whether Team is for this shop, so that it can be started again. */
  startsAgain: boolean;
  people: {
    id: string;
    email: string;
    /** Their role, and since when. */
    about: string;
  }[];
}) {
  const [said, setSaid] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <section aria-labelledby="people" className="mt-8">
      <h2
        ref={heading}
        id="people"
        tabIndex={-1}
        className="text-lg font-semibold focus:outline-none"
      >
        In this workspace
      </h2>
      <output className="block wrap-anywhere">{said}</output>
      <ul className="-mx-4 mt-3 divide-y divide-line border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x">
        {people.map(({ id, email, about }) => (
          <li key={id} className="px-4 py-4 sm:px-6">
            <p className="font-semibold wrap-anywhere">{email}</p>
            {id === me || !canRemove ? (
              <p>
                {about}
                {id === me && (
                  <>
                    . This is you.{" "}
                    <Link href="/account" prefetch={false} className={link}>
                      Leave on the Account page
                    </Link>
                  </>
                )}
              </p>
            ) : (
              <AskOnceMore
                about={about}
                warning={
                  <>
                    Their account and sign-in are deleted at once. What they
                    decided stays, with their name and email address. Keys that
                    they made or saw go on working. Revoke those under{" "}
                    <Link href="/keys" prefetch={false} className={link}>
                      API keys
                    </Link>
                    . This can&rsquo;t be undone.
                    {endedBy && (
                      <TeamStays endedBy={endedBy} startsAgain={startsAgain} />
                    )}
                  </>
                }
                first={
                  <>
                    Remove<span className="sr-only"> {email}</span>
                  </>
                }
                keep="Keep them"
                sure="Remove them"
                busy="Removing…"
                act={async () => {
                  const result = await removeAction(workspace, id).catch(
                    ifLost("lost" as const),
                  );
                  if (result !== "ok" && result !== "gone")
                    return { problem: refused[result] };
                  // Before their row goes, and the focus with it.
                  heading.current?.focus();
                  setSaid(
                    result === "ok"
                      ? `${email} is removed.`
                      : `${email} was already gone.`,
                  );
                }}
              />
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
