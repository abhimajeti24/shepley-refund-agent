"use client";

import { useState } from "react";
import { attempt } from "@/auth/attempt";
import { authClient } from "@/auth/client";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";

/** Sends the answer, and then the browser back to the app, which waits for it. */
export function Decide({
  query,
  shown,
}: {
  query: string;
  /** Who reads this page, and the workspace it names. A yes counts for no other. */
  shown: { userId: string; workspaceId: string };
}) {
  const [state, setState] = useState<"ready" | "yes" | "no" | "sent">("ready");
  const [problem, setProblem] = useState("");
  const off = useBeforeScripts();

  async function answer(accept: boolean) {
    setState(accept ? "yes" : "no");
    setProblem("");
    let back = "";
    const failure = await attempt(async () => {
      const { data, error } = await authClient.$fetch<{ url: string }>(
        "/oauth2/consent",
        { method: "POST", body: { accept, oauth_query: query, ...shown } },
      );
      back = data?.url ?? "";
      return { error };
    });
    if (back) {
      setState("sent");
      return window.location.assign(back);
    }
    // Signed out, signed in as somebody else, in another workspace or in none, or
    // too late: the page says what is so now.
    if (failure && [400, 401, 403].includes(failure.status ?? 0))
      return window.location.reload();
    setState("ready");
    setProblem("That didn't work. Try again.");
  }

  // A program on their computer may open without leaving this page.
  if (state === "sent")
    return (
      <output className="mt-6 block">
        You are on your way back to the app. You can close this page.
      </output>
    );
  const busy = state !== "ready";
  return (
    <div className="mt-6">
      <div className="flex gap-3">
        <Button
          kind="primary"
          busy={busy}
          disabled={off}
          onClick={() => answer(true)}
          className="flex-1"
        >
          {state === "yes" ? "Connecting…" : "Connect"}
        </Button>
        <Button
          busy={busy}
          disabled={off}
          onClick={() => answer(false)}
          className="flex-1"
        >
          {state === "no" ? "Cancelling…" : "Cancel"}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="mt-1.5 text-sm text-red">
          {problem}
        </p>
      )}
    </div>
  );
}
