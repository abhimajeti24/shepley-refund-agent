import { currentMember } from "@/auth/page";
import { withWorkspace } from "@/db/client";
import { storeOf } from "@/shop/store";
import { NavLink } from "../nav-link";

export default async function SettingsLayout({ children }: LayoutProps<"/">) {
  // The page itself sends away whoever is no member.
  const member = await currentMember();
  const store = member && (await withWorkspace(member.workspaceId, storeOf));
  return (
    <>
      <nav aria-labelledby="settings" className="border-b border-line">
        <h2 id="settings" className="text-slate">
          Settings
        </h2>
        <div className="flex flex-wrap gap-x-4 sm:gap-x-6">
          <NavLink href="/account">Account</NavLink>
          {/* A sample shop has one person. */}
          {store && <NavLink href="/people">People</NavLink>}
          <NavLink href="/limits">Limits</NavLink>
          <NavLink href="/policy">Policy</NavLink>
          <NavLink href="/keys">API keys</NavLink>
          <NavLink href="/plan">Plan</NavLink>
        </div>
      </nav>
      <div className="mt-8">{children}</div>
    </>
  );
}
