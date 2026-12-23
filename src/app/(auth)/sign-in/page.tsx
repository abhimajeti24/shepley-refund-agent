import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { currentUser } from "@/auth/page";
import { OpenShop } from "@/components/open-shop";
import { guestLimits } from "@/guest/limits";
import { safeReturnPath } from "@/lib/return-path";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  const next = safeReturnPath([query.next].flat()[0]);
  if (await currentUser()) redirect(next as "/asks");
  return (
    <>
      <SignInForm next={next} linkFailed={query.error !== undefined} />
      <div className="mt-8 border-t border-line pt-8">
        <OpenShop kind="secondary" />
        <p className="mt-1.5 text-sm text-slate">
          A sample shop of your own for {guestLimits.hours} hours. No email
          needed.{" "}
          <Link
            href="/privacy"
            className="text-carbon underline underline-offset-4 hover:no-underline"
          >
            Privacy
          </Link>
        </p>
      </div>
    </>
  );
}
