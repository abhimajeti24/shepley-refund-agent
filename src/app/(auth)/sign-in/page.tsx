import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser } from "@/auth/page";
import { safeReturnPath } from "@/lib/return-path";
import { SignInForm } from "./sign-in-form";

export const metadata: Metadata = { title: "Sign in" };

export default async function SignIn({ searchParams }: PageProps<"/sign-in">) {
  const query = await searchParams;
  const next = safeReturnPath([query.next].flat()[0]);
  if (await currentUser()) redirect(next as "/asks");
  return <SignInForm next={next} linkFailed={query.error !== undefined} />;
}
