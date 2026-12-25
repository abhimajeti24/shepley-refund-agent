"use client";

import { useEffect, useRef, useState } from "react";
import { ifLost, noReply } from "../answers/buttons";
import type { Barred, Saved } from "./save-setting";
import type { Setting } from "./setting";
import { SignInAgain } from "./sign-in-again";

/**
 * How a settings form saves a new version. When someone else saves while it is
 * open, it shows what they changed and keeps what was typed here. Nothing is
 * saved over that before it was shown.
 */
export function useSaving<V>({
  workspace,
  value,
  version,
  send,
  takeOver,
}: {
  /** Whose setting this is. */
  workspace: string;
  value: V;
  /** The version this is. */
  version: number;
  send: (workspace: string, next: V, basedOn: number) => Promise<Saved>;
  /** Someone else saved. Takes that over, wherever the form still holds what it did before. */
  takeOver: (before: V, now: V) => void;
}) {
  /** The values the form was made from, which a save replaces. */
  const [base, setBase] = useState({ value, version });
  // Problems show once a save was tried. A line that came when a field is left
  // would move whatever is being pressed below it.
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [barred, setBarred] = useState<Barred | null>(null);
  /**
   * What came of the last save. `since` are the values this person last knew, and
   * stays until a save goes through.
   */
  const [came, setCame] = useState<{
    saved?: number;
    problem?: string;
    since?: V;
  }>({});
  /** The newest version the message told of while it was in focus. */
  const [told, setTold] = useState(version);
  /** How often a press led to the message. */
  const [asked, setAsked] = useState(0);
  const said = useRef<HTMLDivElement>(null);

  // Someone else saved, however the page came to hear of it. While a save of
  // this form is under way it may be that one, so its reply comes first.
  if (!busy && version > base.version) {
    setBase({ value, version });
    takeOver(base.value, value);
    setCame({ since: came.since ?? base.value });
  }

  // Pressing Save again leads there again.
  useEffect(() => {
    if (asked) said.current?.focus();
  }, [asked]);
  // What someone else changed comes into view, and the focus stays where it is.
  // Where that is the message itself, this is told, and one line more is shown.
  const { since } = came;
  useEffect(() => {
    const message = said.current;
    if (!since || !message) return;
    if (told !== base.version && message.contains(document.activeElement))
      setTold(base.version);
    else message.scrollIntoView({ block: "nearest" });
  }, [since, base.version, told]);

  async function save(
    next: V,
    /** The id of the first field that cannot be saved. */
    wrong: string | undefined,
    /** Once saved. What was changed since the press stays in the form. */
    done: () => void,
  ) {
    if (busy) return;
    setTried(true);
    if (wrong) return document.getElementById(wrong)?.focus();
    // The first press after someone else's save shows it, and saves nothing.
    if (since && told !== base.version) return setAsked((n) => n + 1);
    setBusy(true);
    setBarred(null);
    setCame({ since });
    const result = await send(workspace, next, base.version).catch(
      ifLost({ problem: noReply }),
    );
    setBusy(false);
    if (result !== "ok") {
      if (result === "stale" || result === "elsewhere") setBarred(result);
      else if (result === "changed") setCame({ since: since ?? base.value });
      else setCame({ ...result, since });
      return setAsked((n) => n + 1);
    }
    const saved = base.version + 1;
    setBase({ value: next, version: saved });
    done();
    setTried(false);
    setCame({ saved });
  }

  return {
    workspace,
    base,
    tried,
    busy,
    save,
    /** The version this form saved last, until something else is to be said. */
    saved: came.saved,
    setBarred,
    /** For the message. */
    message: {
      ref: said,
      barred,
      problem: came.problem,
      /** What to compare the newest version with, when someone else saved it. */
      since,
      now: base.value,
      told: told === base.version,
      onFocus: () => setTold(base.version),
    },
  };
}

type Saving<V> = ReturnType<typeof useSaving<V>>;

/**
 * What these values would mean, asked of the server once nobody has typed for a
 * moment. Undefined until it answers, and null when it cannot say.
 */
export function usePreview<V, P extends object>(
  { workspace, base, setBarred }: Saving<V>,
  /** Null when there is nothing to ask about, and nothing is sent. */
  next: V | null,
  ask: (workspace: string, next: V) => Promise<P | Barred | null>,
): P | null | undefined {
  const [found, setFound] = useState<{ of: string; preview: P | null }>();
  // As text, so the effect runs again only when what it says has changed. The
  // version is in it because the preview compares with the one in force.
  const lookup = next && JSON.stringify({ next, version: base.version });
  useEffect(() => {
    if (!lookup) return;
    let old = false;
    const wait = setTimeout(async () => {
      const preview = await ask(workspace, JSON.parse(lookup).next).catch(
        ifLost(null),
      );
      if (old) return;
      const no = typeof preview === "string";
      setBarred(no ? preview : null);
      setFound({ of: lookup, preview: no ? null : preview });
    }, 400);
    return () => {
      old = true;
      clearTimeout(wait);
    };
  }, [lookup, workspace, ask, setBarred]);
  return found && found.of === lookup ? found.preview : undefined;
}

/**
 * Everything that is said about a save, in one element: it takes the focus, and
 * keeps it when there is more to say. It stands right above Save.
 */
export function SaveMessage<V>({
  what,
  message: { ref, barred, problem, since, now, told, onFocus },
  changes,
  touched,
  undoes,
}: {
  what: Setting;
  message: Saving<V>["message"];
  /** What one version changed in another, a line for each. */
  changes: (before: V, after: V) => string[];
  /** Whether the form holds something that is not saved. */
  touched: boolean;
  /** What a save would undo of theirs, in words. */
  undoes?: string;
}) {
  if (!barred && !problem && !since) return null;
  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      onFocus={onFocus}
      // In view together with Save, which stands below it.
      className="-mx-2 mt-3 grid scroll-mt-4 scroll-mb-20 gap-3 rounded-sm px-2 py-1"
    >
      {barred === "stale" && <SignInAgain what={what} newTab />}
      {barred === "elsewhere" && (
        <p className="text-red">
          You are signed in to another workspace now. Reload the page to see its{" "}
          {what}.
        </p>
      )}
      {problem && <p className="text-red">{problem}</p>}
      {since && (
        <div>
          <p className="text-red">
            The {what} changed since you opened this page.
          </p>
          <ul className="mt-1 list-disc space-y-1 pl-5 wrap-anywhere tabular-nums">
            {changes(since, now).map((change) => (
              <li key={change}>{change}</li>
            ))}
          </ul>
          {/* Beside another problem it would not help, or not be sure. */}
          {touched && !barred && !problem && told && (
            <p className="mt-1">
              Your changes are not saved. Save again to keep them. {undoes}
            </p>
          )}
        </div>
      )}
    </div>
  );
}
