import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser, signedInLately } from "@/auth/page";
import { Moss } from "@/components/moss";
import { OpenShop } from "@/components/open-shop";
import { guestLimits } from "@/guest/limits";
import { env } from "@/lib/env";
import { HOME, safeReturnPath } from "@/lib/return-path";
import { REVIEW } from "@/review/plugin";
import { contact } from "@/site/contact";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  const next = safeReturnPath([query.next].flat()[0]);
  const user = await currentUser();
  // A guest is signed in to no account, so they get the form. Sent into the app
  // instead, nobody who opened a guest shop first could sign in.
  const guest = Boolean(user?.guest);
  const signedIn = Boolean(user) && !guest;
  // Sent here to sign in once more, for a page that wants a recent sign-in.
  const again =
    signedIn && query.again !== undefined && !(await signedInLately());
  if (signedIn && !again) redirect(next as "/asks");
  const review =
    next === HOME
      ? ("/review" as const)
      : (`/review?next=${encodeURIComponent(next)}` as const);
  // No mail can reach a reviewer, so a link is no way for them.
  if (user?.id === REVIEW) redirect(review);
  return (
    <>
      <SignInForm
        next={next}
        again={again}
        guest={guest}
        linkFailed={query.error !== undefined}
        writeTo={contact.email}
      />
      {env.REVIEW_LOGIN && (
        <Link
          href={review}
          prefetch={false}
          className="mt-3 inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
        >
          For reviewers: sign in with a username and password
        </Link>
      )}
      {guest && (
        <div className="mt-8 border-t border-line pt-8">
          <OpenShop kind="secondary" theirs />
        </div>
      )}
      {!again && !guest && (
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
