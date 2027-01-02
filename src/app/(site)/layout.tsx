import Link from "next/link";
import { Button } from "@/components/button";
import { OpenShop } from "@/components/open-shop";
import { Wordmark } from "@/components/wordmark";
import { paymentsAre } from "@/lib/env";
import { product } from "@/lib/product";
import { MENU, SiteMenu } from "./site-menu";

const link =
  "flex min-h-11 items-center text-slate transition-colors hover:text-ink";

const Results = () => (
  <Link href="/results" prefetch={false} className={link}>
    Results
  </Link>
);
const Docs = () => (
  <Link href="/docs" prefetch={false} className={link}>
    Docs
  </Link>
);
const GitHub = () => (
  <a href={product.repo} className={link}>
    GitHub
  </a>
);

/** In the footer only. */
const pages = [
  ["How it was built", "/case-study"],
  ["Pricing", "/pricing"],
  ["About", "/about"],
  ["Contact", "/contact"],
  ["Terms", "/terms"],
  ["Refunds", "/refunds"],
  ["Privacy", "/privacy"],
];

/** The public pages. Nothing here may reach the database. */
export default function SiteLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="wide border-b border-line bg-paper">
        <div className="flex items-start justify-between gap-x-6">
          <Link href="/" prefetch={false} className="py-3">
            <Wordmark />
          </Link>
          <Button popoverTarget={MENU} className="my-2.5 md:hidden">
            Menu
          </Button>
          <SiteMenu>
            <nav aria-label="Site" className="md:mt-2 md:flex md:gap-x-6">
              <Results />
              <Docs />
              <Link href="/docs/security" prefetch={false} className={link}>
                Security
              </Link>
              <GitHub />
            </nav>
            {/* A fixed width, so nothing moves when its words change. */}
            <div className="md:w-48 md:py-2.5">
              <OpenShop kind="secondary" check />
            </div>
          </SiteMenu>
        </div>
      </header>
      {/* The sections of the front page go from edge to edge by themselves. */}
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6 has-[>.wide]:max-w-none has-[>.wide]:p-0">
        {children}
      </main>
      <footer className="wide border-t border-line">
        <div className="py-6 text-sm">
          <p className="text-slate">
            {product.name} is in a pilot, by invitation.{" "}
            {paymentsAre() === "live"
              ? "The sample shop is made up."
              : "Payments for its plans are a test, and the sample shop is made up."}
          </p>
          <nav
            aria-label="Footer"
            className="mt-2 grid grid-cols-2 gap-x-6 sm:flex sm:flex-wrap"
          >
            <Results />
            <Docs />
            {pages.map(([name, href]) => (
              <Link key={href} href={href} prefetch={false} className={link}>
                {name}
              </Link>
            ))}
            <GitHub />
            <Link href="/sign-in" prefetch={false} className={link}>
              Sign in
            </Link>
          </nav>
        </div>
      </footer>
    </div>
  );
}
