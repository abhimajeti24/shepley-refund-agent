"use client";

import { type FormEvent, useState } from "react";
import { attempt } from "@/auth/attempt";
import { authClient } from "@/auth/client";
import { Button } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";

const reviewProblem = ({ status, code }: { status?: number; code?: string }) =>
  code === "WAIT"
    ? "Too many tries. Wait 15 minutes, then try again."
    : // The sign-in library's own limit, for one address.
      status === 429
      ? "Too many tries. Wait a minute, then try again."
      : // 400: longer than any name or password here.
        status === 401 || status === 400
        ? "That name or password isn't right."
        : "You weren't signed in. The problem is on our side, not your password. Try again.";

export function ReviewForm({ next }: { next: string }) {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const off = useBeforeScripts();

  async function signIn(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy) return;
    const typed = new FormData(e.currentTarget);
    // A space often comes along with a paste, and neither of the two has one.
    const sent = (field: string) => String(typed.get(field)).trim();
    setBusy(true);
    setProblem("");
    const failure = await attempt(() =>
      authClient.signIn.review({
        username: sent("username"),
        password: sent("password"),
      }),
    );
    if (!failure) return window.location.assign(next);
    setBusy(false);
    setProblem(reviewProblem(failure));
  }

  return (
    <form className="mt-6 space-y-5" onSubmit={signIn}>
      <TextField
        id="username"
        label="Username"
        autoComplete="username"
        autoCapitalize="none"
        spellCheck={false}
        readOnly={busy}
      />
      <TextField
        id="password"
        label="Password"
        type="password"
        autoComplete="current-password"
        problem={problem}
        readOnly={busy}
      />
      <Button
        type="submit"
        kind="primary"
        busy={busy}
        disabled={off}
        className="w-full"
      >
        {busy ? "Signing in…" : "Sign in"}
      </Button>
    </form>
  );
}
