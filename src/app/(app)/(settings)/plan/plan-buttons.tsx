"use client";

import { useRouter } from "next/navigation";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import { Button, buttonLook } from "@/components/button";
import { NewTab } from "../../answers/answer-form";
import { ifLost, noReply } from "../../answers/buttons";
import { AskOnceMore } from "../account/ask-once-more";
import { SignInAgain } from "../sign-in-again";
import { endAction, startAction } from "./actions";
import type { Change } from "./shown";

type Came = Awaited<ReturnType<typeof startAction | typeof endAction>>;
/** Why a press changed nothing. For the others the page shows what holds now. */
const cannot: Partial<Record<Came, ReactNode>> = {
  stale: <SignInAgain what="plan" />,
  forbidden: "Only an admin can change the plan.",
  guest: "A guest shop stays on Sandbox.",
  elsewhere:
    "You are signed in to another workspace now. Reload the page to see its plan.",
  down: "It didn't go through, as far as we know. Press again.",
  lost: noReply,
};
const after = "Team can be started again.";
const ending = {
  end: `Ending it keeps Team to the end of the paid month. After that the plan is Sandbox, and ${after}`,
  "end now": `This month isn't paid, so ending it takes Team away at once. ${after}`,
};

/** What can be done about Team, and the page asking Razorpay again. */
export function PlanButtons({
  workspace,
  state,
  change,
  payAt,
  goesOn,
  silent,
  canAsk,
}: {
  /** Whose plan this is. */
  workspace: string;
  /** What holds, as one text: another one is another state. */
  state: string;
  /** Null for who may not change it, and where there is nothing to change. */
  change: Change | null;
  /** Razorpay's page, while it waits for a payment. */
  payAt: string | null;
  /** Whether Razorpay may have news. */
  goesOn: boolean;
  /** Razorpay did not answer this time. */
  silent: boolean;
  /** Whether there is a button to ask Razorpay again. */
  canAsk: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  /** Why a press changed nothing, and the state it was pressed in. */
  const [problem, setProblem] = useState<{ in: string; said: ReactNode }>();
  /** The state in which Razorpay was asked again. */
  const [asked, setAsked] = useState<string>();
  /** When the page last asked. */
  const last = useRef(0);
  /** Whether something on the page had the focus then. */
  const focused = useRef(false);
  const begin = useCallback(() => {
    last.current = Date.now();
    focused.current = document.activeElement !== document.body;
  }, []);

  // Someone who comes back from paying finds the news. Never on a timer: the
  // host counts what a page left open asks for.
  useEffect(() => {
    last.current = Date.now();
    // The router keeps this page as it was. After this, its back button asks too.
    return () => router.refresh();
  }, [router]);
  useEffect(() => {
    if (!goesOn || busy) return;
    const seen = () => {
      if (document.visibilityState !== "visible") return;
      if (Date.now() - last.current < 5_000) return;
      begin();
      start(() => router.refresh());
    };
    document.addEventListener("visibilitychange", seen);
    return () => document.removeEventListener("visibilitychange", seen);
  }, [goesOn, busy, router, begin]);

  // What had the focus may be gone with the state it was for.
  useEffect(() => {
    if (busy || !focused.current) return;
    focused.current = false;
    if (document.activeElement === document.body)
      document.getElementById("team")?.focus();
  }, [busy]);

  function askAgain() {
    begin();
    setAsked(undefined);
    start(async () => {
      router.refresh();
      // Told together with what came of it.
      setAsked(state);
    });
  }

  /** Busy until the page shows what came of it, or gives why nothing did. */
  const press = (action: typeof startAction | typeof endAction) =>
    new Promise<{ problem: ReactNode } | undefined>((done) => {
      begin();
      start(async () => {
        const came = await action(workspace).catch(ifLost("lost" as const));
        if (["ok", "already", "none", "down"].includes(came)) {
          last.current = Date.now();
          router.refresh();
        }
        done(came in cannot ? { problem: cannot[came] } : undefined);
      });
    });
  async function pressHere(action: typeof startAction | typeof endAction) {
    setProblem(undefined);
    const no = await press(action);
    if (no) setProblem({ in: state, said: no.problem });
  }

  return (
    <>
      {payAt && (
        <>
          <p className="mt-4">
            Pay with this test card:{" "}
            <strong className="font-semibold whitespace-nowrap tabular-nums">
              4718 6091 0820 4366
            </strong>
            , any later date and any CVV. Choose Skip OTP, then type any six
            digits.
          </p>
          <a
            href={payAt}
            target="_blank"
            rel="noopener noreferrer"
            className={`mt-4 inline-flex items-center ${buttonLook("primary")}`}
          >
            Pay at Razorpay
            <NewTab />
          </a>
          <p className="mt-4">
            It opens in a new tab. When Razorpay says the payment went through,
            come back here.
          </p>
        </>
      )}
      {change === "start" && (
        <p className="mt-4">You pay at Razorpay, with a test card.</p>
      )}
      {(canAsk || change === "start" || change === "drop") && (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {canAsk && (
            <Button busy={busy} onClick={askAgain}>
              {busy ? "Asking Razorpay…" : "Ask again"}
            </Button>
          )}
          {change === "start" && (
            <Button
              kind="primary"
              busy={busy}
              onClick={() => pressHere(startAction)}
            >
              {busy ? "Asking Razorpay…" : "Start Team"}
            </Button>
          )}
          {change === "drop" && (
            <Button busy={busy} onClick={() => pressHere(endAction)}>
              Stay on Sandbox
            </Button>
          )}
          <output>
            {asked === state &&
              !busy &&
              (silent
                ? "Still no answer."
                : "Razorpay says it isn't paid yet.")}
          </output>
        </div>
      )}
      {problem?.in === state && (
        <div
          role="alert"
          className={`mt-3 ${typeof problem.said === "string" ? "text-red" : ""}`}
        >
          {problem.said}
        </div>
      )}
      {(change === "end" || change === "end again" || change === "end now") && (
        <div className="mt-4">
          <AskOnceMore
            // Another state asks anew.
            key={`${state} ${change}`}
            about={ending[change === "end now" ? change : "end"]}
            first={
              change === "end again" ? "Ask again to end Team" : "End Team"
            }
            keep="Not now"
            sure="End it"
            busy="Asking Razorpay…"
            act={() => press(endAction)}
          />
        </div>
      )}
    </>
  );
}
