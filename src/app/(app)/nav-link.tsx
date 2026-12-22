"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

export function NavLink({
  href,
  children,
}: {
  href: "/asks" | "/cases" | "/answers" | "/shop" | "/account";
  children: ReactNode;
}) {
  const here = usePathname().startsWith(href);
  return (
    <Link
      href={href}
      aria-current={here ? "page" : undefined}
      className="flex h-14 items-center border-y-2 border-transparent text-slate transition-colors hover:text-ink aria-[current]:border-b-carbon aria-[current]:font-semibold aria-[current]:text-ink"
    >
      {children}
    </Link>
  );
}
