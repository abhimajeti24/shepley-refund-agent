"use client";

import { type ReactNode, useEffect, useRef, useState } from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { ifLost } from "../../answers/buttons";
import { note } from "../setting";
import { SignInAgain } from "../sign-in-again";
import { confirmPolicyAction } from "./actions";

type Answer = Awaited<ReturnType<typeof confirmPolicyAction>>;
const again = <SignInAgain what="policy" to="confirm the policy" newTab />;
/** Why a press confirmed nothing. */
const cannot: Record<Exclude<Answer, "ok">, ReactNode> = {
  stale: again,
  forbidden: "Only an admin can confirm the policy.",
  elsewhere:
    "You are signed in to another workspace now. Reload the page to see its policy.",
  changed: "The policy has changed since you opened this page. Read it again.",
  failed: "Something went wrong. Try again.",
};

/** Until an admin of a store has said that the policy is theirs, and then who did. */
export function ConfirmPolicy({
  workspace,
  version,
  confirmed,
}: {
  workspace: string;
  /** The version this page shows. */
  version: number;
  /** Who confirmed it and when, in a sentence. Null until somebody has. */
  confirmed: string | null;
}) {
  const [busy, setBusy] = useState(false);
  /** What came of the last press, and which version the page showed then. */
  const [last, setLast] = useState<{ came: Answer; on: number }>();
  // It holds for one version only: "changed" for the newer one it tells of,
  // which reaches this page right before that answer or right after it.
  const [shown, setShown] = useState(version);
  if (version !== shown) {
    setShown(version);
    if (last?.came !== "changed" || last.on !== shown) setLast(undefined);
  }
  const came = last?.came;
  const unready = useBeforeScripts();
  const said = useRef<HTMLParagraphElement>(null);
  // The button that had the focus is gone then. One frame later, as the form
  // below scrolls to its own message when it hears of a newer version.
  const answered = came === "ok" || came === "changed";
  useEffect(() => {
    if (!answered || !confirmed) return;
    const later = requestAnimationFrame(() => said.current?.focus());
    return () => cancelAnimationFrame(later);
  }, [answered, confirmed]);

  async function confirm() {
    setBusy(true);
    setLast(undefined);
    const came = await confirmPolicyAction(workspace, version).catch(
      ifLost("failed" as const),
    );
    setLast({ came, on: version });
    setBusy(false);
  }

  if (confirmed) {
    // A save confirms too, so what they said yes to can be another text by now.
    const changed = came === "changed";
    return (
      <>
        {changed && (
          <p
            ref={said}
            role="alert"
            tabIndex={-1}
            className="mt-2 text-red focus:outline-none"
          >
            {cannot.changed}
          </p>
        )}
        <p
          ref={changed ? undefined : said}
          tabIndex={-1}
          className="mt-2 focus:outline-none"
        >
          {confirmed}
        </p>
      </>
    );
  }
  return (
    <div className={`mt-6 py-4 ${note}`}>
      <p>
        Shepley works by this policy. You can change the numbers of days and add
        clauses. Its own clauses can't be taken out.
      </p>
      {came && came !== "ok" && (
        <div
          role="alert"
          className={`mt-3 ${came === "stale" ? "" : "text-red"}`}
        >
          {cannot[came]}
        </div>
      )}
      <Button
        kind="primary"
        busy={busy}
        disabled={unready}
        onClick={confirm}
        className="mt-3"
      >
        This is our policy
      </Button>
    </div>
  );
}
