"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  useTransition,
} from "react";
import { Button } from "@/components/button";
import { useNews } from "@/components/use-news";
import { ifLost, noReply } from "../answers/buttons";
import { undoAction } from "./actions";
import type { Filled } from "./finish";

/** What waits five seconds after an approval, in words. */
export type Going = {
  askId: string;
  doing: string;
  stopped: string;
  /** What an undo that comes too late says, where nothing is being carried out. */
  late?: string;
  /** The case whose reply staff copy once it has gone through, if they do. */
  copyFrom: string | false;
};
type Desk = {
  online: boolean;
  checked: number;
  /** Whether something can still be undone. */
  undoing: boolean;
  /** On its way to another page: what a press leaves on this one is lost. */
  moving: boolean;
  /**
   * After a decision: say so, offer Undo if something is going out, then move
   * on. With `stay` it moves to the same ask, whose panel opens.
   */
  decided: (
    said: ReactNode,
    next: string | null,
    going?: Going,
    stay?: boolean,
  ) => void;
  /**
   * From the panel to the next ask, with what to say when an answer was saved,
   * and what to do next, if anything. Undo stays open.
   */
  moveOn: (next: string | null, saved: ReactNode, todo?: string) => void;
  /** A sample case started: what to do next was about that one. */
  started: () => void;
  /** How many decisions stayed on their ask. */
  stayed: number;
  /**
   * True once after a person opened an ask or decided one: its heading takes
   * focus, or its panel does when it stayed.
   */
  claimFocus: (who?: "ask" | "panel") => boolean;
  /** What was filled in on a case, about the proposal that is asked again. */
  kept: Kept | null;
  keep: (kept: Kept | null) => void;
};
type Kept = { caseId: string; hash: string; filled: Filled };
const DeskContext = createContext<Desk | null>(null);

export function useDesk(): Desk {
  const desk = useContext(DeskContext);
  if (!desk) throw new Error("useDesk needs a Desk around it");
  return desk;
}

const watchOnline = (change: () => void) => {
  addEventListener("online", change);
  addEventListener("offline", change);
  return () => {
    removeEventListener("online", change);
    removeEventListener("offline", change);
  };
};

const shown = (el: Element | null): el is HTMLElement =>
  el instanceof HTMLElement && el.checkVisibility();
const typing = (el: EventTarget | null) =>
  el instanceof HTMLElement &&
  Boolean(el.closest("input, textarea, select, [contenteditable]"));

/**
 * The Asks screen's own keys, announcements, Undo and polling. Stays mounted
 * while a person moves from ask to ask, so Undo outlives the page it began on.
 */
export function Desk({ children }: { children: ReactNode }) {
  const router = useRouter();
  const online = useSyncExternalStore(
    watchOnline,
    () => navigator.onLine,
    () => true,
  );
  const [said, setSaid] = useState<{
    text: ReactNode;
    todo?: string;
    /** The approval whose reply is still to be copied. It holds until undone. */
    approved?: Going;
    extra: string;
  }>({ text: "", extra: "" });
  const [going, setGoing] = useState<(Going & { until: number }) | null>(null);
  const [checked, setChecked] = useState(() => Date.now());
  const [stayed, setStayed] = useState(0);
  const [kept, keep] = useState<Kept | null>(null);
  const [moving, startMoving] = useTransition();
  const wantsFocus = useRef<"ask" | "panel" | null>(null);
  const status = useRef<HTMLOutputElement>(null);

  // Runs ask in the background, so look again every few seconds.
  // ponytail: polling; a stream from the runs is the upgrade if this gets busy.
  useNews(
    3_000,
    useCallback(() => {
      router.refresh();
      setChecked(Date.now());
    }, [router]),
  );

  useEffect(() => {
    const open = (e: MouseEvent) => {
      if ((e.target as Element).closest?.("[data-ask-link]"))
        wantsFocus.current = "ask";
    };
    const press = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
        const approve = document.querySelector('[data-key="approve"]');
        if (!shown(approve)) return;
        e.preventDefault();
        // What staff do in Shopify first is never closed by a habit of the hand:
        // this leads to the button, which is read out with what to do.
        if (approve.dataset.byStaff) return approve.focus();
        // Held down, it would press again whatever the first press led to.
        if (!e.repeat) approve.click();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
      const key = e.key.toLowerCase();
      if (key === "c" || key === "d") {
        const button = document.querySelector(
          `[data-key="${key === "c" ? "change" : "decline"}"]`,
        );
        if (!shown(button)) return;
        e.preventDefault();
        button.click();
      }
      if (key === "j" || key === "k") {
        const links = [
          ...document.querySelectorAll<HTMLElement>("[data-ask-link]"),
        ].filter(shown);
        if (!links.length) return;
        const at = links.findIndex(
          (l) =>
            l === document.activeElement ||
            (!links.includes(document.activeElement as HTMLElement) &&
              (l.hasAttribute("aria-current") || l.hasAttribute("data-open"))),
        );
        const to =
          key === "j"
            ? Math.min(at + 1, links.length - 1)
            : Math.max(at - 1, 0);
        e.preventDefault();
        links[to].focus();
      }
    };
    document.addEventListener("click", open);
    document.addEventListener("keydown", press);
    return () => {
      document.removeEventListener("click", open);
      document.removeEventListener("keydown", press);
    };
  }, []);

  const decided = useCallback(
    (text: ReactNode, next: string | null, g?: Going, stay = false) => {
      setSaid({
        text,
        approved: g,
        extra: g ? ` ${g.doing} in 5 seconds. Undo is open until then.` : "",
      });
      setGoing(g ? { ...g, until: Date.now() + 5_000 } : null);
      wantsFocus.current = stay ? "panel" : "ask";
      if (stay) setStayed((n) => n + 1);
      startMoving(() => router.push(next ? `/asks/${next}` : "/asks"));
    },
    [router],
  );
  const moveOn = useCallback(
    (next: string | null, saved: ReactNode, todo?: string) => {
      if (saved) {
        setSaid((s) => ({ ...s, text: saved, todo, extra: "" }));
        // Undoing the approval also stops the answer saved from it.
        setGoing(
          (g) =>
            g && { ...g, stopped: `${g.stopped} The answer you saved is off.` },
        );
      }
      wantsFocus.current = "ask";
      startMoving(() => router.push(next ? `/asks/${next}` : "/asks"));
    },
    [router],
  );
  const started = useCallback(
    () => setSaid((s) => ({ ...s, todo: undefined })),
    [],
  );
  const claimFocus = useCallback((who: "ask" | "panel" = "ask") => {
    const yes = wantsFocus.current === who;
    if (yes) wantsFocus.current = null;
    return yes;
  }, []);
  const undoing = going !== null;
  const desk = useMemo(
    () => ({
      online,
      checked,
      undoing,
      moving,
      decided,
      moveOn,
      started,
      stayed,
      claimFocus,
      kept,
      keep,
    }),
    [
      online,
      checked,
      undoing,
      moving,
      decided,
      moveOn,
      started,
      stayed,
      claimFocus,
      kept,
    ],
  );

  return (
    <DeskContext.Provider value={desk}>
      {/* The status line stays mounted, so screen readers hear what lands in it. */}
      <div
        className={`${!online || said.text || going ? "mb-5" : ""} ${going ? "sticky top-0 z-10 bg-sheet py-2" : ""}`}
      >
        {!online && (
          <p className="mb-3 rounded-sm border border-slate bg-paper px-4 py-3">
            You&rsquo;re offline. Decisions are off until you&rsquo;re back, and
            nothing is saved meanwhile.
          </p>
        )}
        <output ref={status} tabIndex={-1} className="block focus:outline-none">
          {said.text}
          {said.todo && ` ${said.todo}`}
          {/* Also true while it goes out, and if it ends with a person. */}
          {said.approved?.copyFrom && (
            <>
              {" Once the case is closed, you copy the reply there. "}
              <Link
                href={`/cases/${said.approved.copyFrom}`}
                prefetch={false}
                className="text-carbon underline underline-offset-4 hover:no-underline"
              >
                Open the case
              </Link>
            </>
          )}
          {said.extra && <span className="sr-only">{said.extra}</span>}
        </output>
        {going && (
          <Countdown
            key={going.askId}
            going={going}
            onEnd={() => setGoing(null)}
            onUndone={(text, stopped) => {
              // A late reply leaves a newer Undo open, and a person typing alone.
              setGoing((g) => (g?.askId === going.askId ? null : g));
              // Of an older one, the words would be taken for the newer one's.
              setSaid(({ approved }) => ({
                text,
                approved:
                  !stopped && approved?.askId === going.askId
                    ? approved
                    : undefined,
                extra: "",
              }));
              // The Undo button is gone, and the panel may go with it.
              if (!typing(document.activeElement)) status.current?.focus();
            }}
          />
        )}
      </div>
      {children}
    </DeskContext.Provider>
  );
}

function Countdown({
  going,
  onEnd,
  onUndone,
}: {
  going: Going & { until: number };
  onEnd: () => void;
  onUndone: (said: string, stopped: boolean) => void;
}) {
  const [left, setLeft] = useState(5);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const tick = setInterval(() => {
      const s = Math.ceil((going.until - Date.now()) / 1_000);
      if (s <= 0) onEnd();
      else setLeft(s);
    }, 200);
    return () => clearInterval(tick);
  }, [going.until, onEnd]);

  async function undo() {
    if (busy) return;
    setBusy(true);
    // Said by the desk, so also when the countdown has ended by then.
    const result = await undoAction(going.askId).catch(ifLost(null));
    onUndone(
      result === null
        ? noReply
        : result === "undone"
          ? `Stopped. ${going.stopped}`
          : result === "too_late"
            ? (going.late ??
              "Too late to undo: it is already being carried out.")
            : "That can't be undone from here.",
      result === "undone",
    );
  }

  return (
    <div className="mt-2 flex items-center justify-between gap-x-4 rounded-sm border border-slate bg-paper py-1 pr-1 pl-4">
      <span className="tabular-nums">
        {going.doing} in {left} s
      </span>
      <Button onClick={undo} busy={busy}>
        Undo
      </Button>
    </div>
  );
}

/** A heading that takes focus when a person arrives here by opening or deciding. */
export function Heading({
  level,
  className = "",
  children,
}: {
  level: 1 | 2;
  className?: string;
  children: ReactNode;
}) {
  const { claimFocus } = useDesk();
  const self = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (claimFocus()) self.current?.focus();
  }, [claimFocus]);
  const Tag = level === 1 ? "h1" : "h2";
  return (
    <Tag
      ref={self}
      tabIndex={-1}
      className={`text-2xl font-semibold text-balance focus:outline-none ${className}`}
    >
      {children}
    </Tag>
  );
}

/** For what opens on an ask just approved: it takes the focus. */
export function usePanelFocus<T extends HTMLElement>() {
  const { stayed, claimFocus } = useDesk();
  const self = useRef<T>(null);
  // The page can show it before the desk hears of the decision, or after.
  useEffect(() => {
    if (stayed && claimFocus("panel")) self.current?.focus();
  }, [stayed, claimFocus]);
  return self;
}

/**
 * "Checked just now", from the last time the screen looked. It looks at least
 * twice a minute until nobody seems to be there: then it says how to go on.
 */
export function LastChecked() {
  const { checked, online } = useDesk();
  const [now, setNow] = useState(checked);
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(tick);
  }, []);
  const min = Math.floor((Math.max(now, checked) - checked) / 60_000);
  if (min < 1) return <>Checked just now.</>;
  return (
    <>
      Checked {min} min ago.{online && " Press anywhere to check again."}
    </>
  );
}
