import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { currentUser, currentWorkspace } from "@/auth/page";
import { SignOut } from "@/components/sign-out";
import { WelcomeForm } from "./welcome-form";

export const metadata: Metadata = { title: "Name your workspace" };

export default async function Welcome() {
  const user = await currentUser();
  if (!user) redirect("/sign-in?next=%2Fwelcome");
  if (await currentWorkspace()) redirect("/asks");
  return (
    <>
      <WelcomeForm />
      <div className="mt-8 border-t border-line pt-6">
        <p className="text-sm break-words text-slate">
          Signed in as {user.email}
        </p>
        <SignOut kind="quiet" />
      </div>
    </>
  );
}
