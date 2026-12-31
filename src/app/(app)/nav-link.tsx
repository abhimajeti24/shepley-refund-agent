"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export function NavLink({
  href,
  pages = [href],
  children,
}: {
  href:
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
      className="flex h-14 items-center border-y-2 border-transparent text-slate transition-colors hover:text-ink aria-[current]:border-b-carbon aria-[current]:font-semibold aria-[current]:text-ink"
    >
      {children}
    </Link>
  );
}
