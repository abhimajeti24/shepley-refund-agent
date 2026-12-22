"use client";

import { usePathname } from "next/navigation";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";

const SayContext = createContext<(text: string, path?: string) => void>(
  () => {},
);
/** Says what came of a change, here or on the page it leads to. */
export const useSay = () => useContext(SayContext);

/**
 * Stays mounted between the Answers pages, because the button that made a
 * change is often gone after it. What it says takes focus, so nobody loses
 * their place, and it stays on the page it is about.
 */
export function Said({ children }: { children: ReactNode }) {
  const here = usePathname();
  const line = useRef<HTMLParagraphElement>(null);
  const [said, setSaid] = useState<{ text: string; path: string } | null>(null);
  const say = useCallback(
    (text: string, path = location.pathname) => setSaid({ text, path }),
    [],
  );
  const shown = said?.path === here ? said : null;
  useEffect(() => {
    if (shown) line.current?.focus();
  }, [shown]);
  return (
    <SayContext.Provider value={say}>
      {shown && (
        <p ref={line} tabIndex={-1} className="mb-5 focus:outline-none">
          {shown.text}
        </p>
      )}
      {children}
    </SayContext.Provider>
  );
}
