import { and, eq } from "drizzle-orm";
import type { Metadata } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { MOST_A_DAY, wantsMail } from "@/asks/mail";
import {
  currentUser,
  currentWorkspace,
  pageMember,
  signedInLately,
} from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { auth } from "@/auth/server";
import { standing, stillCharged } from "@/billing/subscription";
import { SignOut } from "@/components/sign-out";
import { connectedApps } from "@/connect/connected";
import { member as members } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { paymentsAre } from "@/lib/env";
import { day } from "@/lib/format";
import { dropData } from "@/lib/log";
import { REVIEW } from "@/review/plugin";
import { storeOf } from "@/shop/store";
import { roleWords } from "../setting";
import { closeShopAction } from "./actions";
import { AskMail } from "./ask-mail";
import { AskOnceMore } from "./ask-once-more";
import { Connected } from "./connected";
import { DeleteMine, Leave } from "./leave";
import { Passkeys } from "./passkeys";

export const metadata: Metadata = { title: "Account" };

/** Whether this admin can go and leave another one in the workspace. */
const notTheLast = async (workspaceId: string) =>
  (await authDb
    .$count(
      members,
      and(eq(members.organizationId, workspaceId), eq(members.role, "admin")),
    )
    .catch(dropData)) > 1;

export default async function Account() {
  const member = await pageMember("/account");
  // They log in with a password, and no mail can reach their made-up address.
  const reviewer = member.userId === REVIEW;
  const [user, workspace, passkeys, apps, askMail, store] = await Promise.all([
    currentUser(),
    currentWorkspace(),
    // Refused to a guest and to a reviewer, who can have none.
    member.guest || reviewer
      ? null
      : auth.api.listPasskeys({ headers: await headers() }).catch(dropData),
    // Nor can either connect an AI app.
    member.guest || reviewer ? null : connectedApps(member.userId),
    reviewer ? null : wantsMail(member),
    withWorkspace(member.workspaceId, storeOf),
  ]);
  const plan = await standing(member.workspaceId);
  const endedBy = stillCharged(plan);
  return (
    <div className="max-w-xl">
      <h1 className="text-2xl font-semibold">Account</h1>
      <div className="sheet mt-6">
        <dl className="space-y-3 px-4 py-6 sm:px-6">
          {!member.guest && !reviewer && <Row name="Email">{user?.email}</Row>}
          <Row name="Workspace">{workspace?.name}</Row>
          <Row name="Role">{roleWords[member.role]}</Row>
        </dl>
        {member.guest ? (
          <div className={part}>
            <AskOnceMore
              about="Its orders, cases and answers are deleted. This can’t be undone."
              first="Close this shop now"
              keep="Keep the shop"
              sure="Close and delete it"
              busy="Closing…"
              act={closeShopAction}
            />
          </div>
        ) : (
          <>
            {askMail !== null && (
              <section aria-labelledby="email" className={part}>
                <h2 id="email" className="text-xl font-semibold">
                  Email
                </h2>
                <AskMail
                  userId={member.userId}
                  on={askMail}
                  note="ask-mail-note"
                />
                <p id="ask-mail-note" className="text-slate">
                  After five minutes, and once more after a day. At most{" "}
                  {MOST_A_DAY} a day.
                </p>
              </section>
            )}
            {passkeys && (
              <section aria-labelledby="passkeys" className={part}>
                <h2 id="passkeys" className="text-xl font-semibold">
                  Passkeys
                </h2>
                <p className="mt-2">
                  Sign in with your fingerprint, face or device PIN. No email
                  needed.
                </p>
                <Passkeys
                  items={passkeys.map(({ id, createdAt }) => ({
                    id,
                    added: day(new Date(createdAt)),
                  }))}
                />
              </section>
            )}
            {apps && <Connected userId={member.userId} apps={apps} />}
            <div className={part}>
              <SignOut />
            </div>
          </>
        )}
      </div>
      {!member.guest && (
        <section
          aria-labelledby="leave"
          className="sheet mt-8 px-4 py-6 sm:px-6"
        >
          <h2 id="leave" className="text-xl font-semibold">
            Leave
          </h2>
          {hasRole(member.role, "admin") ? (
            <Leave
              userId={member.userId}
              workspace={workspace?.name ?? ""}
              mine={
                store &&
                ((await notTheLast(member.workspaceId))
                  ? "possible"
                  : "last_admin")
              }
              endedBy={endedBy}
              team={plan.plan === "team"}
              payments={paymentsAre()}
              installed={
                store?.state === "connected" || store?.state === "lost"
              }
              fresh={await signedInLately()}
            />
          ) : store ? (
            <DeleteMine
              userId={member.userId}
              admin={false}
              endedBy={endedBy}
              fresh={await signedInLately()}
            />
          ) : (
            <p className="mt-2">An admin of this workspace can delete it.</p>
          )}
        </section>
      )}
    </div>
  );
}

/** One after another on the same sheet. */
const part = "border-t border-line px-4 py-6 sm:px-6";

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="sm:flex sm:gap-x-6">
    <dt className="shrink-0 text-slate sm:w-28">{name}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </div>
);
