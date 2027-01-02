"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

const looks = {
  // At the foot of a phone's screen, and down the side of a wide one.
  menu: "relative flex h-14 min-w-0 flex-1 flex-col items-center justify-center gap-y-0.5 text-xs aria-[current]:text-carbon lg:h-11 lg:flex-none lg:flex-row lg:justify-start lg:gap-x-3 lg:rounded-sm lg:px-3 lg:text-base lg:hover:bg-line/50 lg:aria-[current]:bg-paper lg:aria-[current]:text-ink lg:aria-[current]:shadow-xs",
  tab: "-mb-px flex h-11 items-center border-b-2 border-transparent aria-[current]:border-b-carbon aria-[current]:text-ink xl:mb-0 xl:rounded-sm xl:border-b-0 xl:px-3 xl:hover:bg-rail xl:aria-[current]:bg-rail",
};

export function NavLink({
  href,
  pages = [href],
  look,
  className = "",
  children,
}: {
  href:
    | "/home"
    | "/asks"
    | "/cases"
    | "/answers"
    | "/shop"
    | "/account"
    | "/people"
    | "/limits"
    | "/policy"
    | "/keys"
    | "/plan";
  /** Where it is current, when it leads to one of several pages. */
  pages?: string[];
  look: keyof typeof looks;
  className?: string;
  children: ReactNode;
}) {
  const path = usePathname();
  const here = pages.some((page) => path.startsWith(page));
  return (
    // Not loaded ahead: each time a page asks for news, all of these would be
    // asked for again.
    <Link
      href={href}
      prefetch={false}
      aria-current={here ? "page" : undefined}
      className={`text-slate transition-colors hover:text-ink focus-visible:-outline-offset-2 aria-[current]:font-semibold ${looks[look]} ${className}`}
    >
      {children}
    </Link>
  );
}
