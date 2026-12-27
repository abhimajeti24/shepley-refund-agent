import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser, signedInLately } from "@/auth/page";
import { Moss } from "@/components/moss";
import { OpenShop } from "@/components/open-shop";
import { guestLimits } from "@/guest/limits";
import { env } from "@/lib/env";
import { HOME, safeReturnPath } from "@/lib/return-path";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  const next = safeReturnPath([query.next].flat()[0]);
  const signedIn = Boolean(await currentUser());
  // Sent here to sign in once more, for a page that wants a recent sign-in.
  const again =
    signedIn && query.again !== undefined && !(await signedInLately());
  if (signedIn && !again) redirect(next as "/asks");
  return (
    <>
      <SignInForm
        next={next}
        again={again}
        linkFailed={query.error !== undefined}
      />
      {env.REVIEW_LOGIN && (
        <Link
          href={
            next === HOME
              ? "/review"
              : `/review?next=${encodeURIComponent(next)}`
          }
          prefetch={false}
          className="mt-3 inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
        >
          Sign in with a username and password
        </Link>
      )}
      {!again && (
        <div className="group mt-8 border-t border-line pt-8">
          <OpenShop kind="secondary" />
          <div className="mt-1.5 flex justify-between gap-x-4">
            <p className="text-sm text-slate">
              A sample shop of your own for {guestLimits.hours} hours. No email
              needed.{" "}
              <Link
                href="/privacy"
                className="text-carbon underline underline-offset-4 hover:no-underline"
              >
                Privacy
              </Link>
            </p>
            {/* Keeps its place, so nothing moves. The button says when it is busy. */}
            <div className="invisible shrink-0 group-has-[[aria-disabled]]:visible">
              <Moss pose="working" size={96} />
            </div>
          </div>
        </div>
      )}
    </>
  );
}
