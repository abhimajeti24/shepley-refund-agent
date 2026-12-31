import Link from "next/link";
import { OpenShop } from "@/components/open-shop";
import { Wordmark } from "@/components/wordmark";
import { paymentsAre } from "@/lib/env";
import { product } from "@/lib/product";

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
      <header className="border-b border-line bg-paper">
        <div className="mx-auto flex max-w-5xl flex-wrap items-start justify-between gap-x-4 px-4 sm:gap-x-6 sm:px-6">
          <Link href="/" prefetch={false} className="py-3">
            <Wordmark />
          </Link>
          <nav
            aria-label="Site"
            className="order-last flex w-full gap-x-6 sm:order-none sm:mt-2 sm:ml-auto sm:w-auto"
          >
            <Results />
            <Docs />
            <Link href="/docs/security" prefetch={false} className={link}>
              Security
            </Link>
            <GitHub />
          </nav>
          {/* A fixed width, so nothing moves when its words change. */}
          <div className="w-48 py-2">
            <OpenShop kind="secondary" check />
          </div>
        </div>
      </header>
      <main className="mx-auto w-full max-w-5xl flex-1 px-4 py-10 sm:px-6">
        {children}
      </main>
      <footer className="border-t border-line">
        <div className="mx-auto max-w-5xl px-4 py-6 text-sm sm:px-6">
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
