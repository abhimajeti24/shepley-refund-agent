import { asc, eq } from "drizzle-orm";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { pageMember, signedInLately } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { noStoreForTeam, standing, stillCharged } from "@/billing/subscription";
import { member as members, user } from "@/db/auth-schema";
import { authDb, withWorkspace } from "@/db/client";
import { longDay } from "@/lib/format";
import { dropData } from "@/lib/log";
import { storeOf } from "@/shop/store";
import { note, roleWords } from "../setting";
import { SignInAgain } from "../sign-in-again";
import { PeopleList } from "./people";

export const metadata: Metadata = { title: "People" };

/** Who works in a store's workspace. A sample shop has one person, and no page. */
export default async function People() {
  const member = await pageMember("/people");
  const store = await withWorkspace(member.workspaceId, storeOf);
  if (!store) notFound();
  const people = await authDb
    .select({
      id: user.id,
      email: user.email,
      role: members.role,
      since: members.createdAt,
    })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .where(eq(members.organizationId, member.workspaceId))
    .orderBy(asc(members.createdAt), asc(user.id))
    .catch(dropData);
  const admin = hasRole(member.role, "admin");
  const fresh = await signedInLately();
  const endedBy = stillCharged(await standing(member.workspaceId));
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold">People</h1>
      <p className="mt-2">
        Everyone here can read this store&rsquo;s cases and orders. To invite
        somebody,{" "}
        <Link
          href="/contact"
          prefetch={false}
          className="text-carbon underline underline-offset-4 hover:no-underline"
        >
          ask us
        </Link>
        .
      </p>
      {!admin ? (
        <p className={`mt-4 py-3 ${note}`}>
          Only an admin can remove somebody.
        </p>
      ) : (
        !fresh && (
          <div className={`mt-4 py-1 ${note}`}>
            <SignInAgain what="people" />
          </div>
        )
      )}
      <PeopleList
        // Nothing of one workspace is carried into another.
        key={member.workspaceId}
        workspace={member.workspaceId}
        me={member.userId}
        canRemove={admin && fresh}
        endedBy={endedBy}
        startsAgain={!noStoreForTeam(store)}
        people={people.map(({ since, role, ...one }) => ({
          ...one,
          about: `${roleWords[role]}, since ${longDay(since)}`,
        }))}
      />
    </div>
  );
}
