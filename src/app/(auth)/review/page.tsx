import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { currentUser } from "@/auth/page";
import { env } from "@/lib/env";
import { safeReturnPath, signInAgain } from "@/lib/return-path";
import { REVIEW } from "@/review/plugin";
import { LeavesShop } from "../leaves-shop";
import { ReviewForm } from "./review-form";

export const metadata: Metadata = {
  title: "Sign in with a username and password",
  // robots.txt does not name it: anyone can read that.
  robots: { index: false },
};

/**
 * Where the payment company's reviewers log in. It shows its form to someone
 * who is signed in too: they may have been sent to do it once more.
 */
export default async function Review({ searchParams }: PageProps<"/review">) {
  // Waits for a request, so the setting is looked at then and not at the build.
  const query = await searchParams;
  if (!env.REVIEW_LOGIN) notFound();
  const next = safeReturnPath([query.next].flat()[0]);
  const user = await currentUser();
  return (
    <>
      <h1 className="text-2xl font-semibold">
        Sign in with a username and password
      </h1>
      <p className="mt-3">
        For the people who look at this site for Razorpay, our payment company.
      </p>
      {user?.guest && <LeavesShop />}
      <ReviewForm next={next} />
      {/* A reviewer has no other way: that page would send them back here. */}
      {user?.id !== REVIEW && (
        <Link
          href={signInAgain(next)}
          prefetch={false}
          className="mt-3 inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
        >
          Other ways to sign in
        </Link>
      )}
    </>
  );
}
