import { randomUUID } from "node:crypto";
import type { BetterAuthPlugin, GenericEndpointContext } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  createAuthMiddleware,
  formCsrfMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { count, eq, sql } from "drizzle-orm";
import { start } from "workflow/api";
import { member, organization, user } from "@/db/auth-schema";
import { authTransaction } from "@/db/client";
import { closeFlow, closeShop, sweep } from "@/leaving/close";
import { logError } from "@/lib/log";
import { loginIsGone, REVIEW } from "@/review/plugin";
import { seedSampleShop } from "@/shop/seed";
import { closesAt, guestLimits } from "./limits";

/**
 * The sign-in calls a guest may make, and every one under /sign-in. Any other,
 * and any the library adds later, is refused to them. The same holds for the
 * payment company's reviewers, so that no passkey and nobody they invited is
 * left when their login is gone.
 */
const forGuests = new Set([
  "/get-session",
  "/sign-out",
  "/guest",
  "/magic-link/verify",
  "/passkey/generate-authenticate-options",
  "/passkey/verify-authentication",
  // Leads to a page that says that an AI app connects to an account.
  "/oauth2/authorize",
]);

/**
 * The session the cookie names, unless it has run out. Not getSessionFromCtx,
 * which takes a lookup that failed for nobody signed in: here that would let a
 * guest through, or put a guest's cookie over a real person's.
 */
async function sessionOf(ctx: GenericEndpointContext) {
  const token = await ctx.getSignedCookie(
    ctx.context.authCookies.sessionToken.name,
    ctx.context.secret,
  );
  if (!token) return null;
  const found = await ctx.context.internalAdapter.findSession(token);
  return found && found.session.expiresAt > new Date() ? found : null;
}

/** One press gives a visitor a sample shop of their own, without signing up. */
export const guest = () =>
  ({
    id: "guest",
    hooks: {
      before: [
        {
          // The endpoint's own path, however the address was written. Calls
          // from this server run it too, and a few have no path.
          matcher: ({ path = "" }) =>
            !forGuests.has(path) && !path.startsWith("/sign-in/"),
          handler: createAuthMiddleware(async (ctx) => {
            const who = (await sessionOf(ctx))?.user;
            if (who?.guest) throw new APIError("FORBIDDEN", { code: "GUEST" });
            // Also once their login is gone, as the cookie may still be there.
            if (who?.id === REVIEW)
              throw new APIError("FORBIDDEN", { code: "REVIEW" });
          }),
        },
      ],
    },
    endpoints: {
      openGuestShop: createAuthEndpoint(
        "/guest",
        { method: "POST", use: [formCsrfMiddleware] },
        async (ctx) => {
          const who = (await sessionOf(ctx))?.user;
          // The app would send a reviewer whose login is gone back to sign-in.
          if (who && !loginIsGone(who.id)) return ctx.json({ ok: true });
          await sweep(new Date()).catch((e) => logError("guest sweep", e));
          const made = await makeShop();
          if (!made)
            throw new APIError("SERVICE_UNAVAILABLE", { code: "FULL" });
          // As for a real workspace: the orders page offers to try again.
          await seedSampleShop(made.id).catch((e) =>
            logError("sample shop", e),
          );
          const { id, createdAt } = made;
          try {
            await start(closeFlow, [id, closesAt(createdAt)], {
              experimental_retention: 0,
            });
            const session = await ctx.context.internalAdapter.createSession(id);
            await setSessionCookie(ctx, { session, user: made });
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
    const [id, createdAt] = [randomUUID(), new Date()];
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
    // The shop takes its guest's id, so closing them can delete no other.
    await tx
      .insert(organization)
      .values({ id, name: "Guest shop", slug: id, createdAt });
    await tx.insert(member).values({
      id: randomUUID(),
      organizationId: id,
      userId: id,
      role: "admin",
      createdAt,
    });
    return made;
  });
