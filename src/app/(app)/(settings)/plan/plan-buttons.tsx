"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react";
import { plans } from "@/billing/plans";
import { Button, buttonLook } from "@/components/button";
import { rupees } from "@/lib/format";
import { NewTab } from "../../answers/answer-form";
import { ifLost, noReply } from "../../answers/buttons";
import { AskOnceMore } from "../account/ask-once-more";
import { SignInAgain } from "../sign-in-again";
import { endAction, startAction } from "./actions";
import type { Change } from "./shown";

type Came = Awaited<ReturnType<typeof startAction | typeof endAction>>;
/** A link in a sentence. As high as its row, which makes 44 px. */
const inLine =
  "-my-2.5 inline-block py-2.5 text-carbon underline underline-offset-4 hover:no-underline";
/**
 * What whoever pays with real money reads before each press that leads there.
 * `ai` is who works the tickets that are paid for.
 */
function RealPayment({ ai }: { ai: string }) {
  const price = rupees(plans.team.paise);
  return (
    <>
      <p className="mt-4">
        {`You pay ${price} for the first month on Razorpay's own page. After that Razorpay charges ${price} again every month, until you end Team.`}
      </p>
      <p className="mt-2">
        You can end Team on this page at any time. It stays to the end of the
        paid month and is not charged again.
      </p>
      <p className="mt-2">{ai}</p>
    </>
  );
}
/** What starting Team agrees to. */
const Agreed = () => (
  <p className="mt-2">
    By starting Team you agree to the{" "}
    <Link href="/terms" prefetch={false} className={inLine}>
      Terms
    </Link>
    .{" "}
    <Link href="/refunds" prefetch={false} className={inLine}>
      Refunds
    </Link>{" "}
    says when you get money back.
  </p>
);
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

/**
 * Whether a failed press needs no telling beside the state it left, by what was
 * pressed and what can be done now: Team started or ended after all, or the page
 * says itself that Razorpay did not confirm.
 */
export function moot(pressed: Change, now: Change | null) {
  if (pressed === "start" || pressed === "drop") return now !== pressed;
  if (now === "end again") return pressed !== "end again";
  return now === null || now === "start";
}

/** What can be done about Team, and the page asking Razorpay again. */
export function PlanButtons({
  workspace,
  state,
  change,
  payAt,
  payments,
  ai,
  goesOn,
  ending,
  same,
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
  /** The settings say which, and the browser has none of them. */
  payments: "test" | "live";
  /** Whether a model works the tickets, in words. */
  ai: string;
  /** Whether Razorpay may have news. */
  goesOn: boolean;
  /** What ending Team does. */
  ending: string;
  /** Told when Razorpay was asked again and the state is the same. */
  same: string;
  /** Whether there is a button to ask Razorpay again. */
  canAsk: boolean;
}) {
  const router = useRouter();
  const [busy, start] = useTransition();
  /** The press that failed, why, and the state it left: told beside no other. */
  const [failed, setFailed] = useState<{
    press: Change;
    why: ReactNode;
    beside?: string;
  }>();
  if (failed && !failed.beside) setFailed({ ...failed, beside: state });
  else if (failed && (failed.beside !== state || moot(failed.press, change)))
    setFailed(undefined);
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

  /** Busy until the page shows what came of it. */
  const press = (action: typeof startAction | typeof endAction) =>
    new Promise<undefined>((done) => {
      begin();
      setAsked(undefined);
      setFailed(undefined);
      start(async () => {
        const came = await action(workspace).catch(ifLost("lost" as const));
        // Told together with the state it left.
        start(() => {
          if (["ok", "already", "no_store", "none", "down"].includes(came)) {
            last.current = Date.now();
            router.refresh();
          }
          if (change && came in cannot)
            setFailed({ press: change, why: cannot[came] });
        });
        done(undefined);
      });
    });

  return (
    <>
      {payAt && (
        <>
          {payments === "live" ? (
            <>
              <RealPayment ai={ai} />
              <Agreed />
            </>
          ) : (
            <p className="mt-4">
              Pay with this test card:{" "}
              <strong className="font-semibold whitespace-nowrap tabular-nums">
                4718 6091 0820 4366
              </strong>
              , any later date and any CVV. Choose Skip OTP, then type any six
              digits.
            </p>
          )}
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
        <>
          {payments === "live" ? (
            <RealPayment ai={ai} />
          ) : (
            <p className="mt-4">You pay at Razorpay, with a test card.</p>
          )}
          <Agreed />
        </>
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
              onClick={() => press(startAction)}
            >
              {busy ? "Asking Razorpay…" : "Start Team"}
            </Button>
          )}
          {change === "drop" && (
            <Button busy={busy} onClick={() => press(endAction)}>
              Stay on Sandbox
            </Button>
          )}
          <output>{asked === state && !busy && same}</output>
        </div>
      )}
      {(change === "end" || change === "end again" || change === "end now") && (
        <div className="mt-4">
          <AskOnceMore
            // Another state asks anew.
            key={`${state} ${change}`}
            about={ending}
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
      {failed && (
        <div
          role="alert"
          className={`mt-3 ${typeof failed.why === "string" ? "text-red" : ""}`}
        >
          {failed.why}
        </div>
      )}
    </>
  );
}
