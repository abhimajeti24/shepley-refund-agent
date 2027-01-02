"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";

const never = () => () => {};

/** "14:05 tomorrow", by the calendar of `zone`, or of the visitor without one. */
function when(closes: Date, now: number, zone?: string) {
  const time = new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
    timeZone: zone,
  }).format(closes);
  const date = new Intl.DateTimeFormat("en-GB", { timeZone: zone });
  const day = date.format(closes) === date.format(now) ? "today" : "tomorrow";
  return `${time}${zone ? ` ${zone}` : ""} ${day}`;
}

/** Above every page of the app, for guests. */
export function GuestLine({ closes, now }: { closes: Date; now: number }) {
  // The server cannot know the visitor's zone, so it says UTC and the browser
  // puts it right once it has taken over.
  const at = useSyncExternalStore(
    never,
    () => when(closes, Date.now()),
    () => when(closes, now, "UTC"),
  );
  return (
    <p className="border-b border-line px-4 py-2.5 text-sm text-slate sm:px-6 lg:px-10">
      Guest shop. Closes at <time dateTime={closes.toISOString()}>{at}</time>.
      The agent&rsquo;s answers here are recorded; everything after them is
      real. Have an account?{" "}
      {/* 44 px to press, and the line stays as high as it is. */}
      <Link
        href="/sign-in"
        prefetch={false}
        className="-my-3 inline-block py-3 text-carbon underline underline-offset-4 hover:no-underline"
      >
        Sign in
      </Link>
    </p>
  );
}
