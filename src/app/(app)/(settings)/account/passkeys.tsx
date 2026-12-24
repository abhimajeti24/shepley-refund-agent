"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { attempt } from "@/auth/attempt";
import { authClient } from "@/auth/client";
import { Button } from "@/components/button";

const addProblem = (code?: string) =>
  code === "SESSION_NOT_FRESH"
    ? "It's been a while since you signed in. Sign out, sign in again, then add it."
    : code === "ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED"
      ? "This device already has a passkey here."
      : "No passkey was added. Try again when you're ready.";

export function Passkeys({
  items,
}: {
  items: { id: string; added: string }[];
}) {
  const router = useRouter();
  const [refreshing, startRefresh] = useTransition();
  const [working, setWorking] = useState<string | null>(null);
  const [message, setMessage] = useState({ text: "", bad: false });
  const busy = working !== null || refreshing;

  async function change(
    what: string,
    run: Parameters<typeof attempt>[0],
    done: string,
    failed: (code?: string) => string,
  ) {
    setWorking(what);
    setMessage({ text: "", bad: false });
    const failure = await attempt(run);
    setWorking(null);
    if (failure) return setMessage({ text: failed(failure.code), bad: true });
    setMessage({ text: done, bad: false });
    startRefresh(() => router.refresh());
  }

  return (
    <>
      {items.length ? (
        <ul className="mt-4 divide-y divide-line border-y border-line">
          {items.map(({ id, added }) => (
            <li key={id} className="flex items-center justify-between py-2">
              <span>Added {added}</span>
              <Button
                kind="quiet"
                busy={busy}
                aria-label={`Remove the passkey added ${added}`}
                onClick={() =>
                  change(
                    id,
                    () => authClient.passkey.deletePasskey({ id }),
                    "Passkey removed. Email links still work.",
                    () => "The passkey wasn't removed. Try again.",
                  )
                }
              >
                {working === id ? "Removing…" : "Remove"}
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-4 text-slate">No passkeys yet.</p>
      )}
      <Button
        className="mt-5"
        busy={busy}
        onClick={() =>
          change(
            "add",
            () => authClient.passkey.addPasskey(),
            "Passkey added. Use it next time you sign in.",
            addProblem,
          )
        }
      >
        {working === "add" ? "Waiting for your device…" : "Add a passkey"}
      </Button>
      <output
        className={`mt-1.5 block min-h-5 text-sm ${message.bad ? "text-red" : "text-slate"}`}
      >
        {message.text}
      </output>
    </>
  );
}
