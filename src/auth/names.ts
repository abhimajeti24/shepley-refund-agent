import { and, eq } from "drizzle-orm";
import type { Member } from "@/auth/guard";
import { former, user } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { dropData } from "@/lib/log";

/**
 * A person as the screens name them to this member. Someone who worked in this
 * member's store and is gone keeps the name they had, here and nowhere else.
 */
export async function nameOf(
  userId: string,
  member: Member,
  {
    /** False: whoever has no name is not named by their address either. */
    address = true,
    /** The name stands within a sentence, not at its start. */
    inside = false,
  } = {},
) {
  if (userId === member.userId) return inside ? "you" : "You";
  let [row] = await authDb
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .catch(dropData);
  if (!row)
    [row] = await authDb
      .select({ name: former.name, email: former.email })
      .from(former)
      .where(
        and(
          eq(former.organizationId, member.workspaceId),
          eq(former.userId, userId),
        ),
      )
      .catch(dropData);
  return (
    row?.name || (address && row?.email) || (inside ? "someone" : "Someone")
  );
}

/** The same of several people, each asked for once. */
export const namesOf = async (
  userIds: string[],
  member: Member,
  options?: Parameters<typeof nameOf>[2],
) =>
  new Map(
    await Promise.all(
      [...new Set(userIds)].map(
        async (id) => [id, await nameOf(id, member, options)] as const,
      ),
    ),
  );
