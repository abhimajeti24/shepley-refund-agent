import { randomUUID } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { invite, member, organization } from "@/db/auth-schema";
import { type AuthTx, authDb, authTransaction } from "@/db/client";
import { stores } from "@/db/schema";
import { dropData } from "@/lib/log";
import type { Role } from "./roles";

/**
 * The store this person is invited for, and as what. Null for everyone else,
 * and once they have opened its workspace.
 */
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
 * role, and works once: from then on their membership says what they may do.
 * Whoever is taken out or gets another role cannot undo that with it.
 */
export const openStore = (user: {
  id: string;
  email: string;
}): Promise<"opened" | "not_invited" | "has_workspace"> =>
  authTransaction(async (tx) => {
    const address = (await invitedFor(user.email, tx))?.store;
    // One at a time, or two who come first would each make a workspace for it.
    if (address)
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext('store:' || ${address}))`,
      );
    // After the wait, as it may have been for their own first press. Also for
    // someone without an invitation: that press has used it up.
    const [already] = await tx
      .select({ id: member.id })
      .from(member)
      .where(eq(member.userId, user.id));
    if (already) return "has_workspace";
    if (!address) return "not_invited";
    // It may have been taken back during the wait, or be for another store now.
    const [used] = await tx
      .delete(invite)
      .where(
        and(
          eq(invite.email, user.email.toLowerCase()),
          eq(invite.store, address),
        ),
      )
      .returning({ role: invite.role });
    if (!used?.role) return "not_invited";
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
      role: used.role,
      createdAt,
    });
    return "opened";
  }).catch(dropData);
