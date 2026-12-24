import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/auth/page";
import { Moss } from "@/components/moss";
import { OpenShop } from "@/components/open-shop";
import { guestLimits } from "@/guest/limits";
import { onlyReachesOwner } from "@/lib/mail";
import { safeReturnPath } from "@/lib/return-path";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  const next = safeReturnPath([query.next].flat()[0]);
  // Someone sent here to sign in once more is signed in already.
  const again = query.again !== undefined;
  if (!again && (await currentUser())) redirect(next as "/asks");
  return (
    <>
      <SignInForm
        next={next}
        again={again}
        linkFailed={query.error !== undefined}
        ownerOnly={onlyReachesOwner()}
      />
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
    </>
  );
}
