import Link from "next/link";
import { currentUser, currentWorkspace } from "@/auth/page";
import { GuestLine } from "@/components/guest-line";
import { StopAll } from "@/components/stop-all";
import { closesAt } from "@/guest/limits";
import { product } from "@/lib/product";
import { NavLink } from "./nav-link";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const [workspace, user] = await Promise.all([
    currentWorkspace(),
    currentUser(),
  ]);
  return (
    <>
      <a
        href="#content"
        className="sr-only rounded-sm bg-carbon px-4 py-3 text-on-carbon focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-10"
      >
        Skip to content
      </a>
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 px-4 sm:px-6">
          <Link
            href="/asks"
            prefetch={false}
            className="py-4 text-xl leading-6 font-semibold"
          >
            {product.name}
          </Link>
          <p className="hidden min-w-0 flex-1 truncate text-slate sm:block">
            {workspace?.name}
          </p>
          <nav
            aria-label="Main"
            className="flex w-full justify-between gap-x-2 sm:ml-auto sm:w-auto sm:gap-x-5"
          >
            <NavLink href="/asks">Asks</NavLink>
            <NavLink href="/cases">Cases</NavLink>
            <NavLink href="/answers">Answers</NavLink>
            <NavLink href="/shop">Orders</NavLink>
            <NavLink
              href="/account"
              pages={[
                "/account",
                "/people",
                "/limits",
                "/policy",
                "/keys",
                "/plan",
              ]}
            >
              Settings
            </NavLink>
          </nav>
          <StopAll />
        </div>
      </header>
      {user?.guest && (
        <GuestLine closes={closesAt(user.createdAt)} now={Date.now()} />
      )}
      <main
        id="content"
        tabIndex={-1}
        className="mx-auto max-w-5xl px-4 py-8 focus:outline-none sm:px-6"
      >
        {children}
      </main>
    </>
  );
}
