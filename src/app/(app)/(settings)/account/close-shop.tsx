"use client";

import { unstable_rethrow } from "next/navigation";
import { useEffect, useId, useRef, useState, useTransition } from "react";
import { Button } from "@/components/button";
import { noReply } from "../../answers/buttons";
import { closeShopAction } from "./actions";

/** A guest ends their shop now. The first press asks, in place. */
export function CloseShop() {
  const warning = useId();
  const [asked, setAsked] = useState<boolean | null>(null);
  const [problem, setProblem] = useState("");
  const [closing, startClosing] = useTransition();
  const first = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  // Focus follows the button that replaced the one pressed, and lands on the
  // harmless one, which is also where a double click lands.
  useEffect(() => {
    if (asked !== null) (asked ? keep : first).current?.focus();
  }, [asked]);

  function close() {
    startClosing(async () => {
      setProblem("");
      try {
        setProblem((await closeShopAction())?.problem ?? "");
      } catch (e) {
        unstable_rethrow(e); // the way to the front page
        setProblem(noReply);
      }
    });
  }

  return (
    <div className="mt-10 border-t border-line pt-8">
      <p id={warning}>
        Its orders, cases and answers are deleted. This can&rsquo;t be undone.
      </p>
      <div className="mt-4 flex flex-wrap gap-3">
        {asked ? (
          <>
            <Button
              key="keep"
              ref={keep}
              busy={closing}
              onClick={() => setAsked(false)}
              aria-describedby={warning}
            >
              Keep the shop
            </Button>
            <Button
              key="delete"
              kind="danger"
              busy={closing}
              onClick={close}
              aria-describedby={warning}
            >
              {closing ? "Closing…" : "Close and delete it"}
            </Button>
          </>
        ) : (
          <Button
            key="first"
            kind="danger"
            ref={first}
            onClick={() => setAsked(true)}
            aria-describedby={warning}
          >
            Close this shop now
          </Button>
        )}
      </div>
      {problem && (
        <p role="alert" className="mt-3 text-red">
          {problem}
        </p>
      )}
    </div>
  );
}
