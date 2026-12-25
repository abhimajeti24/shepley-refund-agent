import type { Metadata } from "next";
import Link from "next/link";
import { type KeyRow, listKeys } from "@/api/keys";
import type { Member } from "@/auth/guard";
import { namesOf } from "@/auth/names";
import { pageMember, signedInLately } from "@/auth/page";
import { hasRole } from "@/auth/roles";
import { day } from "@/lib/format";
import { NewTab } from "../../answers/answer-form";
import { note } from "../setting";
import { Keys, type Listed } from "./keys-form";

export const metadata: Metadata = { title: "API keys" };

export default async function KeysPage() {
  const member = await pageMember("/keys");
  return (
    <div className="max-w-2xl">
      <h1 className="text-2xl font-semibold">API keys</h1>
      <p className="mt-2">
        A key lets your own system send tickets and read what came of them. It
        can't answer a question, change a limit or see anything else.
      </p>
      {/* In a new tab: a key on the screen would be lost by leaving the page. */}
      <Link
        href="/docs/api"
        prefetch={false}
        target="_blank"
        className="inline-flex min-h-11 items-center text-carbon underline underline-offset-4 hover:no-underline"
      >
        How to use a key
        <NewTab />
      </Link>
      {hasRole(member.role, "admin") ? (
        <Keys
          // Nothing of one shop is carried into another.
          key={member.workspaceId}
          workspace={member.workspaceId}
          guest={Boolean(member.guest)}
          fresh={await signedInLately()}
          keys={await listed(await listKeys(member), member)}
        />
      ) : (
        <p className={`mt-4 py-3 ${note}`}>
          Only an admin can see and make keys.
        </p>
      )}
    </div>
  );
}

async function listed(keys: KeyRow[], member: Member): Promise<Listed[]> {
  const names = await namesOf(
    keys.flatMap((k) => k.by ?? []),
    member,
  );
  return keys.map((k) => ({
    id: k.id,
    name: k.name,
    prefix: k.prefix,
    by: k.by === member.userId ? "you" : (names.get(k.by ?? "") ?? "someone"),
    made: day(k.createdAt),
    used: k.lastUsedAt ? `Last used ${day(k.lastUsedAt)}` : "Never used",
    revoked: k.revokedAt && day(k.revokedAt),
  }));
}
