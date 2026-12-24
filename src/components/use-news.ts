"use client";

import { useEffect } from "react";

const MINUTE = 60_000;

/**
 * How long to wait before asking again, by the time since the last sign of
 * life. Null once nobody seems to be there: a page left open would otherwise
 * use up what the hosts give in a month.
 */
export function pace(quiet: number, fast: number): number | null {
  if (quiet < 2 * MINUTE) return fast;
  return quiet < 15 * MINUTE ? 30_000 : null;
}

/**
 * Asks for news every `fast` ms while someone uses the page, slower when they
 * have gone quiet, then not at all. A sign of life after that asks at once.
 * Nothing is asked in a hidden tab or offline. `ask` must keep its identity.
 */
export function useNews(fast: number, ask: () => void) {
  useEffect(() => {
    let seen = Date.now();
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () =>
      document.visibilityState === "visible" && navigator.onLine
        ? pace(Date.now() - seen, fast)
        : null;
    const plan = () => {
      clearTimeout(timer);
      const ms = wait();
      timer = ms === null ? undefined : setTimeout(look, ms);
    };
    const look = () => {
      if (wait() !== null) ask();
      plan();
    };
    const alive = () => {
      const isFast = timer !== undefined && wait() === fast;
      seen = Date.now();
      if (!isFast) look();
    };
    const turned = () =>
      document.visibilityState === "visible" ? alive() : plan();

    plan();
    // Not "click": Safari on a phone sends none for a tap on plain text.
    const signs = ["keydown", "pointerup", "scroll"] as const;
    // Captured, so that a list scrolled inside the page counts too.
    for (const sign of signs) document.addEventListener(sign, alive, true);
    document.addEventListener("visibilitychange", turned);
    addEventListener("focus", alive);
    addEventListener("online", plan);
    addEventListener("offline", plan);
    return () => {
      clearTimeout(timer);
      for (const sign of signs) document.removeEventListener(sign, alive, true);
      document.removeEventListener("visibilitychange", turned);
      removeEventListener("focus", alive);
      removeEventListener("online", plan);
      removeEventListener("offline", plan);
    };
  }, [fast, ask]);
}
