"use client";

import { useEffect, useRef, useState } from "react";

/** The page was here before in this visit, so the next time is a return. */
let shown = false;

// The browser counts a reload and a full load on Back as a return too. This has
// to be known before the sections below are laid out, so before scripts load.
const onReturn = `if (performance.getEntriesByType("navigation").some((n) => /^(reload|back_forward)$/.test(n.type))) document.currentScript.dataset.whole = ""`;

/**
 * Goes before the sections that `offscreen-later` skips with a guessed height.
 * Whoever comes back is put where they were by the number of pixels, and with
 * guesses that is another place. So on a return nothing is skipped at first
 * (`data-whole`). And each time, once the page has loaded, every section is
 * laid out for a moment, one by one: the browser then keeps its real height.
 */
export function RealHeights({ nonce }: { nonce?: string }) {
  const mark = useRef<HTMLScriptElement>(null);
  const [whole] = useState(() => shown);

  useEffect(() => {
    let here = true;
    (async () => {
      if (document.readyState !== "complete")
        await new Promise((go) => addEventListener("load", go, { once: true }));
      for (const section of document.querySelectorAll<HTMLElement>(
        ".offscreen-later",
      )) {
        // Safari has no idle callback. It skips nothing either.
        await new Promise((go) =>
          (window.requestIdleCallback ?? window.setTimeout)(go),
        );
        if (!here) return;
        section.style.contentVisibility = "visible";
        for (let i = 0; i < 2; i++) await new Promise(requestAnimationFrame);
        section.style.contentVisibility = "";
      }
      mark.current?.removeAttribute("data-whole");
    })();
    return () => {
      here = false;
      shown = true;
    };
  }, []);

  return (
    <script
      ref={mark}
      nonce={nonce}
      // Drawn by the browser it would not run, and React warns of that.
      type={typeof window === "undefined" ? undefined : "text/plain"}
      suppressHydrationWarning
      data-whole={whole ? "" : undefined}
    >
      {onReturn}
    </script>
  );
}
