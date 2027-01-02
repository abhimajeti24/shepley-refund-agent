import Link from "next/link";
import { stillWaiting } from "@/asks/queries";
import { currentMember, currentUser, currentWorkspace } from "@/auth/page";
import { GuestLine } from "@/components/guest-line";
import { Icon, Mark } from "@/components/icons";
import { StopAll } from "@/components/stop-all";
import { withWorkspace } from "@/db/client";
import { closesAt } from "@/guest/limits";
import { product } from "@/lib/product";
import { NavLink } from "./nav-link";

export default async function AppLayout({ children }: LayoutProps<"/">) {
  const [workspace, user] = await Promise.all([
    currentWorkspace(),
    currentUser(),
  ]);
  return (
    <div className="lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <a
        href="#content"
        className="sr-only rounded-sm bg-carbon px-4 py-3 text-on-carbon focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-30"
      >
        Skip to content
      </a>
      {/* One header: a slim row above a phone's page with the menu at its foot,
          and a column beside a wide one. */}
      <header className="flex flex-wrap items-center gap-x-3 border-b border-line bg-paper px-4 sm:px-6 lg:sticky lg:top-0 lg:h-dvh lg:flex-col lg:flex-nowrap lg:items-stretch lg:overflow-y-auto lg:border-r lg:border-b-0 lg:bg-rail lg:px-3 lg:py-4">
        <Link
          href="/home"
          prefetch={false}
          className="flex min-w-0 flex-1 items-center gap-x-2.5 rounded-sm py-2.5 lg:flex-none lg:px-1.5 lg:py-1"
        >
          <Mark />
          <span className="min-w-0 leading-5">
            <span className="block font-semibold">{product.name}</span>
            <span className="block truncate text-sm text-slate">
              {workspace?.name}
            </span>
          </span>
        </Link>
        <nav
          id="menu"
          aria-label="Main"
          className="fixed inset-x-0 bottom-0 z-20 flex border-t border-line bg-paper px-1 pb-[env(safe-area-inset-bottom)] lg:static lg:mt-6 lg:flex-col lg:gap-y-1 lg:border-t-0 lg:bg-transparent lg:p-0"
        >
          {/* On a phone the name above leads there, and five have room. */}
          <NavLink look="menu" href="/home" className="max-lg:hidden">
            <Icon name="home" /> Home
          </NavLink>
          <NavLink look="menu" href="/asks">
            <Icon name="asks" /> Asks
            <Waiting />
          </NavLink>
          <NavLink look="menu" href="/cases">
            <Icon name="cases" /> Cases
          </NavLink>
          <NavLink look="menu" href="/answers">
            <Icon name="answers" /> Answers
          </NavLink>
          <NavLink look="menu" href="/shop">
            <Icon name="orders" /> Orders
          </NavLink>
          <NavLink
            look="menu"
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
            <Icon name="settings" /> Settings
          </NavLink>
        </nav>
        <StopAll />
      </header>
      <div className="min-w-0 pb-24 lg:pb-8">
        {user?.guest && (
          <GuestLine closes={closesAt(user.createdAt)} now={Date.now()} />
        )}
        <main
          id="content"
          tabIndex={-1}
          className="mx-auto max-w-6xl px-4 py-6 focus:outline-none sm:px-6 lg:px-10 lg:py-9"
        >
          {children}
        </main>
      </div>
    </div>
  );
}

/**
 * How many asks wait. Canary, because a person is needed.
 * ponytail: as of the last time the page was read. Home and Asks read again by
 * themselves; the others could, once someone misses an ask while on them.
 */
async function Waiting() {
  const member = await currentMember();
  const count =
    member && (await withWorkspace(member.workspaceId, stillWaiting));
  return count ? (
    <span className="rounded-full bg-canary px-1.5 text-xs leading-5 font-semibold text-on-fill tabular-nums max-lg:absolute max-lg:top-1 max-lg:left-1/2 max-lg:ml-1.5 lg:ml-auto lg:px-2">
      {count}
      <span className="sr-only"> waiting</span>
    </span>
  ) : null;
}
