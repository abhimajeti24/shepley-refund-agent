import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { invite, member, organization } from "@/db/auth-schema";
import { type AuthTx, authDb, authTransaction } from "@/db/client";
import { stores } from "@/db/schema";
import { dropData } from "@/lib/log";
import type { Role } from "./roles";

/** The store this person is invited for, and as what. Null for everyone else. */
export async function invitedFor(
  email: string,
  db: typeof authDb | AuthTx = authDb,
): Promise<{ store: string; role: Role } | null> {
  const [found] = await db
    .select({ store: invite.store, role: invite.role })
    .from(invite)
    // The table holds every address in small letters.
    .where(eq(invite.email, email.toLowerCase()))
    .catch(dropData);
  return found?.store && found.role
    ? { store: found.store, role: found.role }
    : null;
}

/**
 * Lets someone who is invited for a store into its workspace, and makes that
 * one for whoever comes first. The invitation alone says which store and which
 * role.
 */
export const openStore = (user: {
  id: string;
  email: string;
}): Promise<"opened" | "not_invited" | "has_workspace"> =>
  authTransaction(async (tx) => {
    const invited = await invitedFor(user.email, tx);
    if (!invited) return "not_invited";
    const { store: address, role } = invited;
    // One at a time, or two who come first would each make a workspace for it.
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('store:' || ${address}))`,
    );
    // After the wait, as it may have been for their own first press.
    const [already] = await tx
      .select({ id: member.id })
      .from(member)
      .where(eq(member.userId, user.id));
    if (already) return "has_workspace";
    const [found] = await tx
      .select({ id: stores.workspaceId })
      .from(stores)
      .where(eq(stores.address, address));
    const [id, createdAt] = [found?.id ?? randomUUID(), new Date()];
    if (!found) {
      await tx.insert(organization).values({
        id,
        name: address.replace(".myshopify.com", ""),
        // Others choose theirs, and one of them could have taken the name.
        slug: randomUUID(),
        createdAt,
      });
      await tx.insert(stores).values({ workspaceId: id, address });
    }
    await tx.insert(member).values({
      id: randomUUID(),
      organizationId: id,
      userId: user.id,
      role,
      createdAt,
    });
    return "opened";
  }).catch(dropData);
