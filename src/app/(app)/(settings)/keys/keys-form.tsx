"use client";

import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { keyLimits } from "@/api/facts";
import { Button } from "@/components/button";
import { TextField } from "@/components/text-field";
import { useBeforeScripts } from "@/components/use-before-scripts";
import { day, plural } from "@/lib/format";
import { ifLost, noReply } from "../../answers/buttons";
import { box } from "../row";
import { note } from "../setting";
import { KeepOpen, SignInAgain } from "../sign-in-again";
import { makeKeyAction, revokeKeyAction } from "./actions";

/** A key as the list shows it. */
export type Listed = {
  id: string;
  name: string;
  prefix: string;
  /** Who made it, as a sentence names them, and the day. */
  by: string;
  made: string;
  /** Left out of one made just now: it may be tried out while it is shown. */
  used?: string;
  /** The day it was, or null while it works. */
  revoked: string | null;
};
/** One made just now, with its text. */
type Made = { id: string; name: string; key: string };

const sheet =
  "-mx-4 border-y border-line bg-paper sm:mx-0 sm:rounded-sm sm:border-x";
const elsewhere =
  "You are signed in to another workspace now. Reload the page to see its keys.";
const guestRule = `A guest shop can have ${plural(keyLimits.guestActive, "active key")}. It stops working when the shop closes.`;

/** Why no more can be made now, or null. */
function whyFull(guest: boolean, active: number, ever: number) {
  if (guest && ever >= keyLimits.guestEver)
    return `A guest shop can make ${keyLimits.guestEver} keys in all, and this one has.`;
  if (guest)
    return active >= keyLimits.guestActive
      ? `${guestRule} Revoke yours to make another.`
      : null;
  return active >= keyLimits.active
    ? `This shop has ${keyLimits.active} active keys, the most it can have. Revoke one to make another.`
    : null;
}

/** A shop's keys, for an admin to make and revoke. */
export function Keys({
  workspace,
  guest,
  fresh,
  keys,
}: {
  /** Whose keys these are. */
  workspace: string;
  guest: boolean;
  /** Whether the sign-in is recent enough to make one. */
  fresh: boolean;
  keys: Listed[];
}) {
  const router = useRouter();
  // A key's text is here and nowhere else, until Done or until the page is left.
  const [shown, setShown] = useState<Made | null>(null);
  /** Those made here, until the page is read again. */
  const [added, setAdded] = useState<Listed[]>([]);
  const [said, setSaid] = useState("");
  /** The name of one that was taken off the screen. */
  const [taken, setTaken] = useState("");
  const heading = useRef<HTMLHeadingElement>(null);

  // A browser may keep the whole page as it is, for its back button.
  useEffect(() => {
    const hide = () => flushSync(() => setShown(null));
    addEventListener("pagehide", hide);
    return () => removeEventListener("pagehide", hide);
  }, []);
  // The router keeps this page too, as the server last sent it: without the keys
  // made since. After this, its back button asks the server again.
  useEffect(() => () => router.refresh(), [router]);

  // By another admin, or in another tab.
  if (shown && keys.some((k) => k.id === shown.id && k.revoked)) {
    setShown(null);
    setTaken(shown.name);
  }

  const all = [
    ...added.filter((a) => !keys.some((k) => k.id === a.id)),
    ...keys,
  ];
  const active = all.filter((k) => !k.revoked);
  const revoked = all.filter((k) => k.revoked);
  const full = whyFull(guest, active.length, all.length);

  return (
    <>
      <output className={`block wrap-anywhere ${taken && "mt-4"}`}>
        {taken &&
          `“${taken}” was revoked from another page, so it is not shown any more.`}
      </output>
      {shown ? (
        <ShownKey
          made={shown}
          onDone={() => {
            setShown(null);
            heading.current?.focus();
            // Not before: if this fails, the browser loads the page anew.
            router.refresh();
          }}
        />
      ) : full ? (
        <p className={`mt-4 py-3 ${note}`}>{full}</p>
      ) : (
        <KeepOpen
          fresh={fresh}
          form={
            <MakeKey
              workspace={workspace}
              about={
                guest
                  ? guestRule
                  : "A key belongs to the shop and works until it is revoked, even when its maker has left."
              }
              onMade={(made) => {
                setSaid("");
                setTaken("");
                setShown(made);
                setAdded((others) => [
                  {
                    id: made.id,
                    name: made.name,
                    prefix: made.key.slice(0, keyLimits.prefix),
                    by: "you",
                    made: day(new Date()),
                    revoked: null,
                  },
                  ...others,
                ]);
              }}
            />
          }
          instead={
            <div className={`mt-4 py-1 ${note}`}>
              <SignInAgain what="keys" />
            </div>
          }
        />
      )}
      <section aria-labelledby="keys" className="mt-10">
        <h2
          ref={heading}
          id="keys"
          tabIndex={-1}
          className="text-lg font-semibold focus:outline-none"
        >
          This shop's keys
        </h2>
        <output className="block wrap-anywhere">{said}</output>
        {active.length ? (
          <ul
            aria-label="Active"
            className={`mt-3 divide-y divide-line ${sheet}`}
          >
            {active.map((k) => (
              <Row key={k.id} listed={k}>
                <Revoke
                  workspace={workspace}
                  listed={k}
                  onRevoked={(words) => {
                    if (shown?.id === k.id) {
                      setShown(null);
                      // The list may have come before this answer.
                      setTaken("");
                    }
                    setSaid(words);
                    heading.current?.focus();
                  }}
                />
              </Row>
            ))}
          </ul>
        ) : (
          <p className="mt-1 text-slate">
            {revoked.length ? "No active keys." : "No keys yet."}
          </p>
        )}
        {revoked.length > 0 && (
          <>
            <h3 id="revoked" className="mt-6 font-semibold">
              Revoked
            </h3>
            <ul
              aria-labelledby="revoked"
              className={`mt-3 divide-y divide-line ${sheet}`}
            >
              {revoked.map((k) => (
                <Row key={k.id} listed={k} />
              ))}
            </ul>
          </>
        )}
      </section>
    </>
  );
}

type Refused = Exclude<Awaited<ReturnType<typeof makeKeyAction>>, object>;
const cannotMake: Record<Exclude<Refused, "stale">, string> = {
  forbidden: "Only an admin can see and make keys.",
  elsewhere,
  bad_name: "This name can't be used. Try another.",
  too_many:
    "There is no room for another key. One was made since you opened this page. Reload it to see.",
  failed:
    "No key came back. One may have been made that nobody has seen. Reload the page, and if it is in the list, revoke it.",
};

function MakeKey({
  workspace,
  about,
  onMade,
}: {
  workspace: string;
  about: string;
  onMade: (made: Made) => void;
}) {
  const [name, setName] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [refused, setRefused] = useState<Refused | null>(null);
  const said = useRef<HTMLDivElement>(null);
  const unready = useBeforeScripts();
  const trimmed = name.trim();
  const problem = !trimmed
    ? "Give it a name first."
    : trimmed.length > keyLimits.name
      ? `Use up to ${keyLimits.name} characters.`
      : undefined;

  async function make() {
    if (busy) return;
    setTried(true);
    if (problem) return document.getElementById("key-name")?.focus();
    setBusy(true);
    setRefused(null);
    const result = await makeKeyAction(workspace, trimmed).catch(
      ifLost("failed" as const),
    );
    if (typeof result === "object") return onMade({ ...result, name: trimmed });
    flushSync(() => {
      setBusy(false);
      setRefused(result);
    });
    said.current?.focus();
  }

  return (
    <form
      aria-label="Make a key"
      noValidate
      className={`mt-4 px-4 py-5 sm:px-6 ${sheet}`}
      onSubmit={(e) => {
        e.preventDefault();
        make();
      }}
    >
      <p className="mb-4">{about}</p>
      <TextField
        id="key-name"
        label="Name"
        // The field takes more, so that nothing pasted is cut off without a word.
        hint={`What uses it, such as Till. Up to ${keyLimits.name} characters.`}
        problem={tried ? problem : undefined}
        autoComplete="off"
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      {refused && (
        <div
          ref={said}
          role="alert"
          tabIndex={-1}
          className="-mx-2 mt-3 rounded-sm px-2 py-1"
        >
          {refused === "stale" ? (
            <SignInAgain what="keys" newTab />
          ) : (
            <p className="text-red">{cannotMake[refused]}</p>
          )}
        </div>
      )}
      <Button
        type="submit"
        kind="primary"
        busy={busy}
        disabled={unready}
        className="mt-5"
      >
        {busy ? "Making…" : "Make a key"}
      </Button>
    </form>
  );
}

const select = (field: HTMLTextAreaElement | null) => {
  field?.focus();
  field?.select();
};

/**
 * A key just made, in place of the form. Not in a form and not a password field:
 * browsers and password managers offer to keep what is in those.
 */
function ShownKey({ made, onDone }: { made: Made; onDone: () => void }) {
  const id = useId();
  const field = useRef<HTMLTextAreaElement>(null);
  const [copied, setCopied] = useState<boolean | null>(null);
  // Selected too, so that it can be copied by hand.
  useEffect(() => select(field.current), []);

  async function copy() {
    setCopied(null);
    try {
      await navigator.clipboard.writeText(made.key);
      setCopied(true);
    } catch {
      setCopied(false);
      select(field.current);
    }
  }

  return (
    <div className={`mt-4 px-4 py-5 sm:px-6 ${sheet}`}>
      <label htmlFor={id} className="font-semibold wrap-anywhere">
        Key “{made.name}”
      </label>
      <textarea
        ref={field}
        id={id}
        rows={2}
        readOnly
        value={made.key}
        autoComplete="off"
        spellCheck={false}
        aria-describedby={`${id}-note`}
        className={`${box} mt-1.5 block resize-none py-2.5 font-mono break-all field-sizing-content`}
      />
      <p id={`${id}-note`} className="mt-2.5">
        This is the only time it's shown. Keep it where your system keeps its
        passwords.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-x-4 gap-y-2">
        {/* As wide as "Make a key", so that a second click there is not on Done. */}
        <Button kind="primary" className="min-w-32" onClick={copy}>
          Copy
        </Button>
        <Button onClick={onDone}>Done</Button>
        <output className={copied === false ? "text-red" : ""}>
          {copied === null
            ? ""
            : copied
              ? "Copied."
              : "It couldn't be copied. The key is selected, so copy it by hand."}
        </output>
      </div>
    </div>
  );
}

/** One key of the list, with what can be done about it. */
function Row({
  listed: { id, name, prefix, by, made, used, revoked },
  children,
}: {
  listed: Listed;
  children?: ReactNode;
}) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 px-4 py-4 sm:px-6">
      <div>
        <p className="font-semibold wrap-anywhere">{name}</p>
        <p
          id={`about-${id}`}
          className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-sm text-slate tabular-nums"
        >
          <span className="font-mono">{prefix}…</span>
          <span className="wrap-anywhere">
            Made by {by}, {made}
          </span>
          {used && <span>{used}</span>}
          {revoked && <span>Revoked {revoked}</span>}
        </p>
      </div>
      {children}
    </li>
  );
}

const cannotRevoke: Record<string, string> = {
  forbidden: "Only an admin can revoke keys.",
  elsewhere,
  lost: noReply,
};

/** Stops one key. The first press asks, in place. */
function Revoke({
  workspace,
  listed: { id, name },
  onRevoked,
}: {
  workspace: string;
  listed: Listed;
  /** With what came of it, in a sentence. */
  onRevoked: (said: string) => void;
}) {
  const warning = useId();
  const [asked, setAsked] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const first = useRef<HTMLButtonElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  // As on Account: focus lands on the button that changes nothing.
  useEffect(() => {
    if (asked !== null) (asked ? keep : first).current?.focus();
  }, [asked]);

  async function revoke() {
    setBusy(true);
    setProblem("");
    const result = await revokeKeyAction(workspace, id).catch(
      ifLost("lost" as const),
    );
    setBusy(false);
    if (result === "ok")
      return onRevoked(
        `“${name}” is revoked. Whatever still uses it is refused.`,
      );
    if (result === "not_found")
      return onRevoked(`“${name}” was already revoked.`);
    setProblem(
      cannotRevoke[result] ??
        "Something went wrong, so this key may still work. Try again.",
    );
  }

  if (!asked)
    return (
      <Button
        ref={first}
        onClick={() => setAsked(true)}
        aria-describedby={`about-${id}`}
      >
        Revoke<span className="sr-only"> “{name}”</span>
      </Button>
    );
  return (
    <div className="col-span-2 mt-3">
      <p id={warning} className="wrap-anywhere">
        Systems that use “{name}” stop at once.
      </p>
      <div className="mt-3 flex flex-wrap gap-3">
        <Button
          ref={keep}
          busy={busy}
          onClick={() => {
            setProblem("");
            setAsked(false);
          }}
          aria-describedby={warning}
        >
          Keep it
        </Button>
        <Button
          kind="danger"
          busy={busy}
          onClick={revoke}
          aria-describedby={warning}
        >
          {busy ? "Revoking…" : "Revoke it"}
        </Button>
      </div>
      {problem && (
        <p role="alert" className="mt-3 text-red">
          {problem}
        </p>
      )}
    </div>
  );
}
