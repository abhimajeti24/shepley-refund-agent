import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { leaveAction } from "@/app/(app)/(settings)/account/actions";
import { AskOnceMore } from "@/app/(app)/(settings)/account/ask-once-more";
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
      <div className="mt-6 border-t border-line pt-6">
        <AskOnceMore
          about="Don’t want a workspace?"
          warning="Your sign-in is deleted. This can’t be undone."
          first="Delete this account"
          keep="Keep it"
          sure="Delete it"
          busy="Deleting…"
          act={leaveAction.bind(null, user.id, null)}
        />
      </div>
    </>
  );
}
