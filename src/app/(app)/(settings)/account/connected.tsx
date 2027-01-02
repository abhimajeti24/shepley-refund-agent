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
  const [pressed, setPressed] = useState("");
  const [busy, start] = useTransition();
  const [done, setDone] = useState("");
  const [problem, setProblem] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);
  const unready = useBeforeScripts();

  /** What a button and the message call an app, so that two are told apart. */
  const called = ({ name, host, address }: (typeof apps)[number]) =>
    `${name} from ${apps.filter((a) => a.name === name && a.host === host).length > 1 ? address : host}`;

  function disconnect(app: (typeof apps)[number]) {
    const { client } = app;
    setPressed(client);
    setDone("");
    setProblem("");
    start(async () => {
      const failed = await disconnectAction(userId, client).catch(
        ifLost({ problem: noReply }),
      );
      if (failed) return setProblem(failed.problem);
      // The list comes new with the reply. Before the row goes, and the focus
      // with it.
      heading.current?.focus();
      setDone(
        `${called(app)} is disconnected. Its calls are refused from now on.`,
      );
    });
  }

  return (
    <section
      aria-labelledby="apps"
      className="border-t border-line px-4 py-6 sm:px-6"
    >
      <h2
        ref={heading}
        id="apps"
        tabIndex={-1}
        className="text-xl font-semibold focus:outline-none"
      >
        Connected apps
      </h2>
      <output className={`block wrap-anywhere ${done && "mt-2"}`}>
        {done}
      </output>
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
                <p className="text-sm wrap-anywhere text-slate">
                  {app.address}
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
                  aria-label={`Disconnect ${called(app)}`}
                  onClick={() => disconnect(app)}
                >
                  {busy && pressed === app.client
                    ? "Disconnecting…"
                    : "Disconnect"}
                </Button>
                <output className="block text-red">
                  {pressed === app.client && problem}
                </output>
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
    </section>
  );
}
