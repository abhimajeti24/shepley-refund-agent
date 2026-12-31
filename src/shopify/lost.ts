import { waitUntil } from "@vercel/functions";
import { and, asc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { standing } from "@/billing/subscription";
import { member, user } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { stores } from "@/db/schema";
import { env, paymentsAre } from "@/lib/env";
import { dropData, logKind } from "@/lib/log";
import { sendMail } from "@/lib/mail";
import { product } from "@/lib/product";

/**
 * A store that lost its access in the last seven days, and not all of its admins
 * know. A mailbox that is gone would otherwise cost a mail each day for ever. One
 * that is being told right now is not among them, unless that began ten minutes
 * ago: then the server stopped in the middle.
 */
export const untold = () =>
  and(
    // `greatest` passes over the one that is null, and is null itself for a store
    // that has its access.
    sql`greatest(${stores.lostAt}, ${stores.removedAt}) > now() - 7 * interval '24 hours'`,
    or(
      isNull(stores.lostToldAt),
      and(
        isNotNull(stores.lostToldTo),
        lt(stores.lostToldAt, sql`now() - interval '10 minutes'`),
      ),
    ),
  );

/** Names the store, and no customer and no order: it is handed neither. */
export function lostMail({
  address,
  removed,
  team,
  live,
}: {
  address: string;
  /** The app was removed in Shopify. Otherwise nobody knows why it ended. */
  removed: boolean;
  /** Whether Team goes on, and whether that is paid with real money. */
  team: boolean;
  live: boolean;
}): { subject: string; text: string } {
  const page = (path: string) => `\n${env.BETTER_AUTH_URL}${path}`;
  return {
    subject: `${product.name} lost its access to your store`,
    text: [
      removed
        ? `${product.name} was removed from ${address} in Shopify. It has no access to the store any more.`
        : `Shopify has ended ${product.name}'s access to ${address}.`,
      `New tickets are refused until the store is connected again. An admin does that here:${page("/shop")}`,
      ...(team
        ? [
            `Team goes on${live ? " and is charged each month" : ""} until you end it on the Plan page:${page("/plan")}`,
          ]
        : []),
      "Every admin of the store gets this mail, whatever they chose for mails about cases.",
    ].join("\n\n"),
  };
}

/**
 * Tells the admins of a store that its access is lost, each of them once for
 * each loss. Any number may call this at once, and one of them does it. Throws
 * when a mail did not go out: whoever got theirs is written down, and `daily`
 * tries the others again. Once the store is connected again nobody gets one.
 */
export async function tellLost(workspaceId: string): Promise<void> {
  const claim = new Date();
  const [store] = await authDb
    .update(stores)
    .set({
      lostToldAt: claim,
      lostToldTo: sql`coalesce(${stores.lostToldTo}, '{}')`,
    })
    .where(and(eq(stores.workspaceId, workspaceId), untold()))
    .returning({
      address: stores.address,
      lostAt: stores.lostAt,
      removedAt: stores.removedAt,
      told: stores.lostToldTo,
    })
    .catch(dropData);
  if (!store) return;
  // Only while it is still ours: connecting again clears it.
  const ours = and(
    eq(stores.workspaceId, workspaceId),
    eq(stores.lostToldAt, claim),
  );
  const write = (set: Partial<Record<"lostToldAt" | "lostToldTo", unknown>>) =>
    authDb
      .update(stores)
      .set(set as object)
      .where(ours)
      .catch(dropData);

  const failed: unknown[] = [];
  try {
    const { plan, endingKnown } = await standing(workspaceId);
    const mail = lostMail({
      address: store.address,
      removed: store.removedAt !== null,
      team: plan === "team" && !endingKnown,
      live: paymentsAre() === "live",
    });
    const admins = await authDb
      .select({ id: user.id, email: user.email })
      .from(member)
      .innerJoin(user, eq(user.id, member.userId))
      .where(
        and(
          eq(member.organizationId, workspaceId),
          eq(member.role, "admin"),
          eq(user.guest, false),
        ),
      )
      .orderBy(asc(user.id))
      .catch(dropData);
    // One person's trouble is not the next one's.
    for (const { id, email } of admins)
      if (!store.told?.includes(id)) {
        // One after another takes a while, and the mail would be untrue by now.
        if (!(await authDb.$count(stores, ours).catch(dropData))) return;
        await sendMail({
          about: "store",
          to: email,
          ...mail,
          key: `lost/${workspaceId}/${+(store.lostAt ?? store.removedAt ?? 0)}/${id}`,
        })
          .then(() =>
            write({
              lostToldTo: sql`array_append(${stores.lostToldTo}, ${id})`,
            }),
          )
          .catch((e) => failed.push(e));
      }
  } catch (e) {
    failed.push(e);
  }
  await write(failed.length ? { lostToldAt: null } : { lostToldTo: null });
  if (failed.length) throw failed[0];
}

/** The same, for whoever has just seen the loss and has an answer to give first. */
export const tellSoon = (workspaceId: string): void =>
  waitUntil(tellLost(workspaceId).catch((e) => logKind("store mail", e)));
