import { randomUUID } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  formCsrfMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { count, eq, sql } from "drizzle-orm";
import { start } from "workflow/api";
import { member, organization, user } from "@/db/auth-schema";
import { authTransaction } from "@/db/client";
import { logError } from "@/lib/log";
import { seedSampleShop } from "@/shop/seed";
import { closeFlow, closeShop, sweep } from "./close";
import { closesAt, guestLimits } from "./limits";

/** One press gives a visitor a sample shop of their own, without signing up. */
export const guest = () =>
  ({
    id: "guest",
    endpoints: {
      openGuestShop: createAuthEndpoint(
        "/guest",
        { method: "POST", use: [formCsrfMiddleware] },
        async (ctx) => {
          if (await getSessionFromCtx(ctx, { disableRefresh: true }))
            return ctx.json({ ok: true });
          await sweep(new Date()).catch((e) => logError("guest sweep", e));
          const made = await makeShop();
          if (!made)
            throw new APIError("SERVICE_UNAVAILABLE", { code: "FULL" });
          // As for a real workspace: the orders page offers to try again.
          await seedSampleShop(made.shop).catch((e) =>
            logError("sample shop", e),
          );
          const { id, createdAt } = made.user;
          try {
            await start(closeFlow, [id, closesAt(createdAt)], {
              experimental_retention: 0,
            });
            const session = await ctx.context.internalAdapter.createSession(id);
            await setSessionCookie(ctx, { session, user: made.user });
          } catch (e) {
            // Nobody can get into this shop, or nothing would close it.
            await closeShop(id).catch((e) =>
              logError("closing a guest shop", e),
            );
            throw e;
          }
          return ctx.json({ ok: true });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;

/** A guest and their empty shop, or null while as many are open as may be. */
const makeShop = () =>
  authTransaction(async (tx) => {
    // One at a time, or two at once would both count the last free place.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('guest'))`);
    const [{ open }] = await tx
      .select({ open: count() })
      .from(user)
      .where(eq(user.guest, true));
    if (open >= guestLimits.open) return null;
    const [id, shop, createdAt] = [randomUUID(), randomUUID(), new Date()];
    const [made] = await tx
      .insert(user)
      .values({
        id,
        name: "Guest",
        email: `guest-${id}@guest.invalid`,
        guest: true,
        createdAt,
      })
      .returning();
    await tx
      .insert(organization)
      .values({ id: shop, name: "Guest shop", slug: shop, createdAt });
    await tx.insert(member).values({
      id: randomUUID(),
      organizationId: shop,
      userId: id,
      role: "admin",
      createdAt,
    });
    return { user: made, shop };
  });
