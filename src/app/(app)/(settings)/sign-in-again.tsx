"use client";

import Link from "next/link";
import { type ReactNode, useState } from "react";
import { signInAgain } from "@/lib/return-path";
import { named } from "./setting";

const toDo = {
  limits: `change ${named.limits}`,
  policy: `change ${named.policy}`,
  keys: "make a key",
  account: "delete it",
  people: "remove somebody",
  plan: "change the plan",
  shop: "connect the store",
};

/** What an admin cannot do now with a sign-in this old, and the way to. */
export const SignInAgain = ({
  what,
  to = toDo[what],
  newTab = false,
}: {
  /** The page to come back to. */
  what: keyof typeof toDo;
  /** Where the page has more than one thing to do. */
  to?: string;
  /** Beside a form, whose values would be lost by leaving the page. */
  newTab?: boolean;
}) => (
  <div className="flex flex-wrap items-center gap-x-4">
    <p className="py-2">To {to}, sign in again. It has been more than a day.</p>
    <Link
      href={signInAgain(`/${what}`)}
      prefetch={false}
      target={newTab ? "_blank" : undefined}
      className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
    >
      Sign in again{newTab && " in a new tab"}
    </Link>
  </div>
);

/**
 * A form for someone whose sign-in is recent, and something else for others.
 * Once shown, the form stays: a page that comes up to date a day later would
 * otherwise throw away what was typed.
 */
export function KeepOpen({
  fresh,
  form,
  instead,
}: {
  fresh: boolean;
  form: ReactNode;
  instead: ReactNode;
}) {
  const [open, setOpen] = useState(fresh);
  if (fresh && !open) setOpen(true);
  return open ? form : instead;
}
