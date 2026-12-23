import { eq } from "drizzle-orm";
import type { Member } from "@/auth/guard";
import { user } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { dropData } from "@/lib/log";

/** A person as the screens name them to this member. */
export async function nameOf(userId: string, member: Member) {
  if (userId === member.userId) return "You";
  const [row] = await authDb
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, userId))
    .catch(dropData);
  return row?.name || row?.email || "Someone";
}
