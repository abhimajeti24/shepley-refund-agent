"use client";

import Link from "next/link";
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

/** What to say, on which page if not this one, and the version to lead to. */
type Say = (text: string, path?: string, newest?: string) => void;
const SayContext = createContext<Say>(() => {});
/** Says what came of a change, here or on the page it leads to. */
export const useSay = () => useContext(SayContext);

/** From an answer that was edited to the version made from it. */
export const NewestVersion = ({ id }: { id: string }) => (
  <>
    {" "}
    <Link
      href={`/answers/${id}`}
      prefetch={false}
      className="text-carbon underline underline-offset-4 hover:no-underline"
    >
      Open the newest version
    </Link>
  </>
);

/**
 * Stays mounted between the Answers pages, because the button that made a
 * change is often gone after it. What it says takes focus, so nobody loses
 * their place, and it stays on the page it is about.
 */
export function Said({ children }: { children: ReactNode }) {
  const here = usePathname();
  const line = useRef<HTMLParagraphElement>(null);
  const [said, setSaid] = useState<{
    text: string;
    path: string;
    newest?: string;
  } | null>(null);
  const say = useCallback<Say>(
    (text, path = location.pathname, newest) => setSaid({ text, path, newest }),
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
          {shown.newest && <NewestVersion id={shown.newest} />}
        </p>
      )}
      {children}
    </SayContext.Provider>
  );
}
