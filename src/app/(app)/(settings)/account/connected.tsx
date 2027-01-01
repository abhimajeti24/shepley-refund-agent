"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { Button } from "@/components/button";
import { useBeforeScripts } from "@/components/use-before-scripts";
import type { connectedApps } from "@/connect/connected";
import { ifLost, noReply } from "../../answers/buttons";
import { disconnectAction } from "./actions";

/** The AI apps that this person connected, each with a button that ends it. */
export function Connected({
  userId,
  apps,
}: {
  /** Whose apps these are. */
  userId: string;
  apps: Awaited<ReturnType<typeof connectedApps>>;
}) {
  const [ending, setEnding] = useState("");
  const [busy, start] = useTransition();
  const [said, setSaid] = useState({ text: "", bad: false });
  const heading = useRef<HTMLHeadingElement>(null);
  const unready = useBeforeScripts();

  function disconnect({ client, name }: (typeof apps)[number]) {
    setEnding(client);
    setSaid({ text: "", bad: false });
    start(async () => {
      const failed = await disconnectAction(userId, client).catch(
        ifLost({ problem: noReply }),
      );
      // The list comes new with the reply. Before the row goes, and the focus
      // with it.
      if (!failed) heading.current?.focus();
      setSaid({
        text:
          failed?.problem ??
          `${name} is disconnected. Its calls are refused from now on.`,
        bad: !!failed,
      });
    });
  }

  return (
    <section aria-labelledby="apps" className="mt-10 border-t border-line pt-8">
      <h2
        ref={heading}
        id="apps"
        tabIndex={-1}
        className="text-xl font-semibold focus:outline-none"
      >
        Connected apps
      </h2>
      {apps.length > 0 && (
        <>
          <p className="mt-2">You connected these AI apps to this workspace.</p>
          <ul className="mt-4 divide-y divide-line border-y border-line">
            {apps.map((app) => (
              <li key={app.client} className="py-4">
                <p className="wrap-anywhere">
                  <strong className="font-semibold">{app.name}</strong> from{" "}
                  {app.host}
                </p>
                <ul className="mt-1 list-disc space-y-1 pl-5 marker:text-slate">
                  {app.can.map((does) => (
                    <li key={does}>{does}</li>
                  ))}
                </ul>
                <p className="mt-1 text-slate">
                  Connected on {app.since}.{" "}
                  {app.used ? `Last used on ${app.used}.` : "Not used yet."}
                </p>
                <Button
                  kind="quiet"
                  busy={busy}
                  disabled={unready}
                  aria-label={`Disconnect ${app.name} from ${app.host}`}
                  onClick={() => disconnect(app)}
                >
                  {busy && ending === app.client
                    ? "Disconnecting…"
                    : "Disconnect"}
                </Button>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className={apps.length ? "mt-3" : "mt-2"}>
        {apps.length === 0 && "No AI app is connected. "}
        <Link
          href="/docs/mcp"
          prefetch={false}
          className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
        >
          How to connect one
        </Link>
      </p>
      <output
        className={`block min-h-6 wrap-anywhere ${said.bad ? "text-red" : ""}`}
      >
        {said.text}
      </output>
    </section>
  );
}
