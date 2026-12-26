import { NavLink } from "../nav-link";

export default function SettingsLayout({ children }: LayoutProps<"/">) {
  return (
    <>
      <nav aria-labelledby="settings" className="border-b border-line">
        <h2 id="settings" className="text-slate">
          Settings
        </h2>
        <div className="flex flex-wrap gap-x-4 sm:gap-x-6">
          <NavLink href="/account">Account</NavLink>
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
