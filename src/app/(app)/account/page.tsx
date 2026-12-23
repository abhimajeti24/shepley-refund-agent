import type { Metadata } from "next";
import { headers } from "next/headers";
import type { ReactNode } from "react";
import { currentUser, currentWorkspace, pageMember } from "@/auth/page";
import type { Role } from "@/auth/roles";
import { auth } from "@/auth/server";
import { SignOut } from "@/components/sign-out";
import { day } from "@/lib/format";
import { dropData } from "@/lib/log";
import { CloseShop } from "./close-shop";
import { Passkeys } from "./passkeys";

export const metadata: Metadata = { title: "Account" };

const roleWords: Record<Role, string> = {
  viewer: "Viewer",
  approver: "Approver",
  admin: "Admin",
};

export default async function Account() {
  const member = await pageMember("/account");
  const [user, workspace, passkeys] = await Promise.all([
    currentUser(),
    currentWorkspace(),
    // Refused to a guest, who can have none.
    member.guest
      ? []
      : auth.api.listPasskeys({ headers: await headers() }).catch(dropData),
  ]);
  return (
    <div className="max-w-xl">
      <h1 className="text-2xl font-semibold">Account</h1>
      <dl className="mt-6 space-y-3">
        {!member.guest && <Row name="Email">{user?.email}</Row>}
        <Row name="Workspace">{workspace?.name}</Row>
        <Row name="Role">{roleWords[member.role]}</Row>
      </dl>
      {member.guest ? (
        <CloseShop />
      ) : (
        <>
          <section
            aria-labelledby="passkeys"
            className="mt-10 border-t border-line pt-8"
          >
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
          <div className="mt-10 border-t border-line pt-8">
            <SignOut />
          </div>
        </>
      )}
    </div>
  );
}

const Row = ({ name, children }: { name: string; children: ReactNode }) => (
  <div className="sm:flex sm:gap-x-6">
    <dt className="shrink-0 text-slate sm:w-28">{name}</dt>
    <dd className="min-w-0 break-words">{children}</dd>
  </div>
);
