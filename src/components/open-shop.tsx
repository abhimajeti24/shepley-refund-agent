"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { guestLimits } from "@/guest/limits";
import { Button, buttonLook } from "./button";

// Looked up by the limit, so changing it fails the type check until the word does.
const tries = ({ 5: "five" } as const)[guestLimits.perDay];

let asking: Promise<boolean> | null = null;
/** Two buttons on one page ask together, once. */
const someoneIsIn = () => {
  asking ??= fetch("/api/auth/get-session")
    .then((r) => (r.ok ? r.json() : null))
    .then(Boolean)
    .finally(() => {
      asking = null;
    });
  return asking;
};

/**
 * The way in. `check` asks after load whether someone is signed in, and then
 * links to their shop. Plain fetch: the sign-in library's client would cost a
 * public page more script than it may have. `theirs` is for a page that knows
 * already that they have a guest shop open.
 */
export function OpenShop({
  kind = "primary",
  check = false,
  theirs = false,
}: {
  kind?: "primary" | "secondary";
  check?: boolean;
  theirs?: boolean;
}) {
  const [signedIn, setSignedIn] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<"tries" | "full" | "other" | null>(
    null,
  );
  const front = usePathname() === "/";

  useEffect(() => {
    if (!check) return;
    someoneIsIn()
      .then(setSignedIn)
      // Then the button stays, and pressing it while signed in opens theirs.
      .catch(() => {});
  }, [check]);

  // Back can bring this page out of the browser's cache with the press that
  // left it still under way.
  useEffect(() => {
    const back = (e: PageTransitionEvent) => e.persisted && setBusy(false);
    addEventListener("pageshow", back);
    return () => removeEventListener("pageshow", back);
  }, []);

  async function open() {
    setBusy(true);
    setProblem(null);
    const r = await fetch("/api/auth/guest", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    }).catch(() => null);
    // A full page load: the app's screens, not this one's.
    if (r?.ok) return window.location.assign("/asks");
    const body = await r?.json().catch(() => null);
    setBusy(false);
    setProblem(
      r?.status === 429 ? "tries" : body?.code === "FULL" ? "full" : "other",
    );
  }

  // A link and not the button: a press of that counts as one of the day's tries.
  if (signedIn || theirs)
    return (
      <Link
        href="/asks"
        prefetch={false}
        className={`block w-full text-center leading-11 ${buttonLook(kind)}`}
      >
        {theirs ? "Back to your guest shop" : "Open Shepley"}
      </Link>
    );

  const still = front ? (
    "The cases on this page still work."
  ) : (
    <>
      The cases on the{" "}
      <Link href="/" prefetch={false} className="underline underline-offset-4">
        front page
      </Link>{" "}
      still work.
    </>
  );
  return (
    <>
      <Button
        kind={kind}
        busy={busy}
        onClick={open}
        className="w-full leading-tight"
      >
        {busy ? "Filling a shop with orders…" : "Open a guest shop"}
      </Button>
      {problem && (
        <p role="alert" className="mt-1.5 text-sm text-red">
          {problem === "tries" ? (
            <>
              Your internet address has used its {tries} tries. Try again
              tomorrow. {still}
            </>
          ) : problem === "full" ? (
            <>All guest shops are in use. Try again later. {still}</>
          ) : (
            "The shop didn't open. Try again."
          )}
        </p>
      )}
    </>
  );
}
