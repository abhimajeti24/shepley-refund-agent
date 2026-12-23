import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Page not found" };

const link =
  "inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline";

export default function NotFound() {
  return (
    <main className="mx-auto max-w-md px-5 py-24">
      <h1 className="text-2xl font-semibold">Page not found</h1>
      <p className="mt-3">
        Nothing is at this address. If it was an order, check the number.
      </p>
      <p className="mt-5 flex flex-wrap gap-x-6">
        <Link href="/shop" className={link}>
          Go to orders
        </Link>
        <Link href="/" className={link}>
          Go to the front page
        </Link>
      </p>
    </main>
  );
}
