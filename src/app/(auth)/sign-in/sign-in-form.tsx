"use client";

import { type FormEvent, useEffect, useRef, useState } from "react";
import { attempt } from "@/auth/attempt";
import { authClient } from "@/auth/client";
import { Button } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { HOME } from "@/lib/return-path";

const RESEND_AFTER = 60;

const linkProblem = (status: number | undefined, ownerOnly: boolean) =>
  status === 429
    ? "Too many tries. Wait a minute, then send it again."
    : status === 400
      ? "That doesn't look like an email address. Check it and send again."
      : status && ownerOnly // no status: the request got no reply
        ? "The link wasn't sent. For now these links only reach the owner of this site."
        : "The link wasn't sent. The problem is on our side, not your address. Try again.";

export function SignInForm({
  next,
  again,
  linkFailed,
  ownerOnly,
}: {
  next: string;
  /** Signed in already, too long ago. A link that failed leads back to this. */
  again: boolean;
  linkFailed: boolean;
  /** The host's mail reaches nobody else, so a stranger is told before trying. */
  ownerOnly: boolean;
}) {
  const [email, setEmail] = useState("");
  const [sent, setSent] = useState(0); // how many links went out
  const [busy, setBusy] = useState<"link" | "passkey" | null>(null);
  const [problem, setProblem] = useState("");
  const [passkeyProblem, setPasskeyProblem] = useState("");
  const off = useBeforeScripts();

  async function send() {
    if (busy) return;
    setBusy("link");
    setProblem("");
    const query = new URLSearchParams({
      ...(next !== HOME && { next }),
      ...(again && { again: "1" }),
    });
    const failure = await attempt(() =>
      authClient.signIn.magicLink({
        email,
        callbackURL: next,
        errorCallbackURL: `/sign-in${query.size ? `?${query}` : ""}`,
      }),
    );
    setBusy(null);
    if (failure) setProblem(linkProblem(failure.status, ownerOnly));
    else setSent((n) => n + 1);
  }

  async function withPasskey() {
    setBusy("passkey");
    setPasskeyProblem("");
    const failure = await attempt(() => authClient.signIn.passkey());
    if (!failure) return window.location.assign(next);
    setBusy(null);
    setPasskeyProblem(
      "No passkey was used. Try again, or use an email link instead.",
    );
  }

  if (sent > 0)
    return (
      <Sent
        key={sent}
        email={email}
        busy={busy === "link"}
        problem={problem}
        onResend={send}
        onChange={() => {
          setSent(0);
          setProblem("");
        }}
      />
    );

  return (
    <>
      <h1 className="text-2xl font-semibold">Sign in</h1>
      {again && (
        <p className="mt-3">
          To change this, sign in again. It has been more than a day.
        </p>
      )}
      {linkFailed && (
        // The sign-in library gives used and expired links the same code.
        <p className="mt-3 text-red">
          This link has expired or was already used. Send a new one.
        </p>
      )}
      <form
        className="mt-6"
        onSubmit={(e: FormEvent) => {
          e.preventDefault();
          send();
        }}
      >
        <TextField
          id="email"
          label="Email"
          type="email"
          autoComplete="email"
          hint={
            ownerOnly
              ? `For now these links only reach the owner of this site.${again ? "" : " Everyone else can open a guest shop below."}`
              : `We'll send a link that signs you in.${again ? "" : " If you're new, it also makes your account."}`
          }
          problem={problem}
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <Button
          type="submit"
          kind="primary"
          busy={busy === "link"}
          disabled={off}
          className="mt-5 w-full"
        >
          {busy === "link" ? "Sending…" : "Send link"}
        </Button>
      </form>
      <div className="mt-8 border-t border-line pt-8">
        <Button
          busy={busy === "passkey"}
          onClick={withPasskey}
          className="w-full"
          aria-describedby="passkey-note"
        >
          {busy === "passkey" ? "Waiting for your passkey…" : "Use a passkey"}
        </Button>
        <p
          id="passkey-note"
          role={passkeyProblem ? "alert" : undefined}
          className={`mt-1.5 text-sm ${passkeyProblem ? "text-red" : "text-slate"}`}
        >
          {passkeyProblem || "If you added one on your Account page."}
        </p>
      </div>
    </>
  );
}

function Sent({
  email,
  busy,
  problem,
  onResend,
  onChange,
}: {
  email: string;
  busy: boolean;
  problem: string;
  onResend: () => void;
  onChange: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const [wait, setWait] = useState(RESEND_AFTER);
  useEffect(() => {
    heading.current?.focus();
    const started = Date.now();
    const timer = setInterval(() => {
      const left = RESEND_AFTER - Math.floor((Date.now() - started) / 1000);
      setWait(Math.max(0, left));
      if (left <= 0) clearInterval(timer);
    }, 500);
    return () => clearInterval(timer);
  }, []);

  return (
    <>
      <h1
        ref={heading}
        tabIndex={-1}
        className="text-2xl font-semibold focus:outline-none"
      >
        Check your email
      </h1>
      <p className="mt-3">
        We sent a sign-in link to{" "}
        <strong className="font-semibold break-words">{email}</strong>. It works
        once, for 10 minutes.
      </p>
      <p className="mt-2 text-slate">
        Nothing there? Look in spam, or send it again.
      </p>
      <Button
        busy={busy || wait > 0}
        onClick={onResend}
        className="mt-6 w-full tabular-nums"
      >
        {busy
          ? "Sending…"
          : wait > 0
            ? `Send again in ${wait} s`
            : "Send again"}
      </Button>
      {problem && (
        <p role="alert" className="mt-1.5 text-sm text-red">
          {problem}
        </p>
      )}
      <Button kind="quiet" onClick={onChange} className="mt-3">
        Use another address
      </Button>
    </>
  );
}
