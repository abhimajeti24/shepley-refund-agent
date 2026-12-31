"use client";

import { unstable_rethrow } from "next/navigation";
import {
  type ReactNode,
  useEffect,
  useId,
  useRef,
  useState,
  useTransition,
} from "react";
import { Button } from "@/components/button";
import { noReply } from "../../answers/buttons";

/** A button for what can't be undone. The first press asks, in place. */
export function AskOnceMore({
  about,
  warning = about,
  first,
  keep,
  sure,
  busy,
  act,
}: {
  /** What stands above the button. */
  about: ReactNode;
  /** What takes its place once it asks. */
  warning?: ReactNode;
  first: ReactNode;
  keep: string;
  sure: string;
  /** What `sure` says while it is done. */
  busy: string;
  /**
   * Leads to sign-in, says that what the page is about has "left", or why not.
   * Nothing where the page itself tells what came of it.
   */
  act: () => Promise<{ problem: ReactNode } | "left" | undefined>;
}) {
  const words = useId();
  const [asked, setAsked] = useState<boolean | null>(null);
  const [problem, setProblem] = useState<ReactNode>("");
  const [acting, startActing] = useTransition();
  const firstButton = useRef<HTMLButtonElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  // Focus follows the button that replaced the one pressed, and lands on the
  // harmless one, which is also where a double click lands.
  useEffect(() => {
    if (asked !== null) (asked ? keepButton : firstButton).current?.focus();
  }, [asked]);

  function go() {
    startActing(async () => {
      setProblem("");
      try {
        const result = await act();
        if (result === "left") {
          window.location.assign("/");
          await new Promise(() => {}); // busy until the page is gone
        } else setProblem(result?.problem ?? "");
      } catch (e) {
        unstable_rethrow(e); // the way to sign-in
        setProblem(noReply);
      }
    });
  }

  return (
    <>
      <p id={words}>{asked ? warning : about}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        {asked ? (
          <>
            <Button
              key="keep"
              ref={keepButton}
              busy={acting}
              onClick={() => setAsked(false)}
              aria-describedby={words}
            >
              {keep}
            </Button>
            <Button
              key="delete"
              kind="danger"
              busy={acting}
              onClick={go}
              aria-describedby={words}
            >
              {acting ? busy : sure}
            </Button>
          </>
        ) : (
          <Button
            key="first"
            kind="danger"
            ref={firstButton}
            onClick={() => setAsked(true)}
            aria-describedby={words}
          >
            {first}
          </Button>
        )}
      </div>
      {problem && (
        <div
          role="alert"
          className={typeof problem === "string" ? "mt-3 text-red" : "mt-3"}
        >
          {problem}
        </div>
      )}
    </>
  );
}
