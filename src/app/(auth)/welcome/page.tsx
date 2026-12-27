import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { cache } from "react";
import { leaveAction } from "@/app/(app)/(settings)/account/actions";
import { AskOnceMore } from "@/app/(app)/(settings)/account/ask-once-more";
import { currentUser, currentWorkspace } from "@/auth/page";
import { invitedFor } from "@/auth/store-invite";
import { SignOut } from "@/components/sign-out";
import { OpenStore } from "./open-store";
import { WelcomeForm } from "./welcome-form";

/** The store whoever is looking is invited for. The title and the page both ask. */
const theirStore = cache(async () => {
  const user = await currentUser();
  return user && (await invitedFor(user.email))?.store;
});

export async function generateMetadata(): Promise<Metadata> {
  return {
    title: (await theirStore()) ? "Open your workspace" : "Name your workspace",
  };
}

export default async function Welcome() {
  const user = await currentUser();
  if (!user) redirect("/sign-in?next=%2Fwelcome");
  if (await currentWorkspace()) redirect("/asks");
  const store = await theirStore();
  return (
    <>
      {store ? <OpenStore store={store} /> : <WelcomeForm />}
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
