"use client";

import { type ReactNode, useActionState, useEffect } from "react";
import { Button } from "@/components/button";
import { KEPT } from "@/daily/kept";
import type { StoreState } from "@/shop/store";
import type { ConnectProblem } from "@/shopify/access";
import { note } from "../(settings)/setting";
import { SignInAgain } from "../(settings)/sign-in-again";
import { connectAction } from "./connect-action";

const problems = new Map<string, string>(
  Object.entries({
    expired: "That attempt is over. Start again.",
    not_yours: "That answer was not from your store, so nothing was connected.",
    refused: "Shopify did not accept the connection. Try again.",
    currency:
      "Shepley works in US dollars and Indian rupees only, and this store uses another currency.",
    permissions:
      "Shopify gave fewer permissions than Shepley needs. Approve all of them.",
    customers:
      "Shopify does not show Shepley your customers' email addresses, so it can't match a ticket to an order.",
    down: "Shopify didn't answer. Try again in a minute.",
    failed:
      "Something went wrong here, and nothing was connected. Try again in a minute.",
  } satisfies Record<ConnectProblem, string>),
);

/** Why a press led nowhere. */
const cannot: Record<
  Extract<Awaited<ReturnType<typeof connectAction>>, string>,
  ReactNode
> = {
  stale: <SignInAgain what="shop" />,
  forbidden: "Only an admin can connect the store.",
  elsewhere:
    "You are signed in to another workspace now. Reload the page to see its store.",
  failed: "Something went wrong. Try again.",
};

/**
 * Who looks at the page. "off": the settings have no app for this store.
 * "stale": an admin who signed in more than a day ago.
 */
export type Who = "admin" | "stale" | "member" | "off";

/** Whether the store is connected, and the way to connect it. */
export function StoreCard({
  workspace,
  address,
  state,
  who,
  problem,
  alone,
}: {
  workspace: string;
  address: string;
  state: StoreState;
  who: Who;
  /** What came of the last try, from the address bar. */
  problem: unknown;
  /** What Shepley would have done without a person, for admins. */
  alone: string | null;
}) {
  const [came, connect, pending] = useActionState(connectAction, undefined);
  const url = typeof came === "object" ? came.url : undefined;
  useEffect(() => {
    if (url) window.location.assign(url);
  }, [url]);
  // Someone who goes back from Shopify may find this page as they left it, with
  // a button that stays busy. Not reload(), which could send the form again.
  useEffect(() => {
    const shown = (e: PageTransitionEvent) => {
      if (e.persisted) window.location.replace("/shop");
    };
    window.addEventListener("pageshow", shown);
    return () => window.removeEventListener("pageshow", shown);
  }, []);

  // Until the browser has left: a second press would undo the first.
  const busy = pending || url !== undefined;
  const off = who === "off";
  // The deletion runs once a day. Where there is no button, nothing about
  // connecting again.
  const goes = (after: string) =>
    `The names, addresses and messages here are deleted ${after} after that or a little later${off ? "" : ", unless you connect again"}.`;
  const says = {
    new: off
      ? "Shepley isn't set up for this store yet."
      : `Connect ${address}, and Shepley can read the orders of the people who write to you. Shopify also asks you to let Shepley change orders. Shepley only refunds or cancels one, and only after a person says yes.`,
    connected: `Connected to ${address}.`,
    lost: `Shopify has ended Shepley's access to the store. No new ticket is taken${off ? "" : " until you connect again"}, and open cases go to a person. ${goes(`${KEPT.lostDays} days`)}`,
    removed: `Shopify says that the app was removed. ${goes(`${KEPT.removedHours} hours`)}`,
  };
  const wrong =
    typeof came === "string" ? cannot[came] : problems.get(String(problem));
  return (
    <div id="connect" className={`mt-6 max-w-prose scroll-mt-6 py-4 ${note}`}>
      <p className="break-words">
        {says[state]}
        {off &&
          state !== "new" &&
          " Shepley isn't set up for this store at the moment."}
      </p>
      {alone && <p className="mt-3">{alone}</p>}
      {!off && state !== "connected" && (
        <div className="mt-3">
          {who === "member" && (
            <p>An admin connects it{state !== "new" && " again"}.</p>
          )}
          {who === "stale" && <SignInAgain what="shop" />}
          {who === "admin" && (
            <>
              {wrong && !busy && (
                <div
                  role="alert"
                  className={`mb-3 ${typeof wrong === "string" ? "text-red" : ""}`}
                >
                  {wrong}
                </div>
              )}
              {/* A form, so that a press before the scripts have loaded counts.
                  The workspace is a field. Bound to the action here, it makes
                  React render the answer to such a press again and again, and
                  the server answers nobody any more. */}
              <form action={connect}>
                <input type="hidden" name="workspace" value={workspace} />
                <Button type="submit" kind="primary" busy={busy}>
                  {busy
                    ? "Opening Shopify…"
                    : state === "new"
                      ? "Connect Shopify"
                      : "Connect again"}
                </Button>
              </form>
            </>
          )}
        </div>
      )}
    </div>
  );
}
