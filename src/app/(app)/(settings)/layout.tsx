import { currentMember } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { storeOf } from "@/shop/store";
import { NavLink } from "../nav-link";

export default async function SettingsLayout({ children }: LayoutProps<"/">) {
  // The page itself sends away whoever is no member.
  const member = await currentMember();
  const store = member && (await withWorkspace(member.workspaceId, storeOf));
  return (
    <div className="xl:grid xl:grid-cols-[10rem_minmax(0,1fr)] xl:items-start xl:gap-x-12">
      <nav
        aria-label="Settings"
        className="flex flex-wrap gap-x-5 border-b border-line sm:gap-x-6 xl:sticky xl:top-9 xl:-ml-3 xl:flex-col xl:gap-y-1 xl:border-b-0"
      >
        <NavLink look="tab" href="/account">
          Account
        </NavLink>
        {/* A sample shop has one person. */}
        {store && (
          <NavLink look="tab" href="/people">
            People
          </NavLink>
        )}
        <NavLink look="tab" href="/limits">
          Limits
        </NavLink>
        <NavLink look="tab" href="/policy">
          Policy
        </NavLink>
        <NavLink look="tab" href="/keys">
          API keys
        </NavLink>
        <NavLink look="tab" href="/plan">
          Plan
        </NavLink>
      </nav>
      <div className="mt-7 xl:mt-0">{children}</div>
    </div>
  );
}
