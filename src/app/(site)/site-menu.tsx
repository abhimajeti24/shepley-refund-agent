"use client";

import { usePathname } from "next/navigation";
import { type ReactNode, useEffect, useRef } from "react";

export const MENU = "site-menu";

/**
 * In a row of the header where there is room for it. On a phone the browser
 * opens and closes it, with or without scripts. Going to a page closes it too.
 */
export function SiteMenu({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDivElement>(null);
  const path = usePathname();
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page is what closes it.
  useEffect(() => menu.current?.hidePopover?.(), [path]);
  return (
    <div
      ref={menu}
      id={MENU}
      popover="auto"
      className="inset-x-0 top-16 bottom-auto m-0 w-full flex-col gap-y-2 border-b border-line bg-paper px-4 pt-2 pb-5 text-ink shadow-lg open:flex md:static md:ml-auto md:flex md:w-auto md:flex-row md:items-start md:gap-x-6 md:overflow-visible md:border-0 md:bg-transparent md:p-0 md:shadow-none"
    >
      {children}
    </div>
  );
}
