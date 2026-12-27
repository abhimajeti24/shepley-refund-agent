import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import type { BetterAuthPlugin } from "better-auth";
import {
  APIError,
  createAuthEndpoint,
  formCsrfMiddleware,
} from "better-auth/api";
import { setSessionCookie } from "better-auth/cookies";
import { eq, sql } from "drizzle-orm";
import { z } from "zod";
import { member, organization, user } from "@/db/auth-schema";
import { authTransaction } from "@/db/client";
import { clearPlaces, takePlaces } from "@/lib/counted";
import { env } from "@/lib/env";
import { logError } from "@/lib/log";
import { seedSampleShop } from "@/shop/seed";

/** The id of the one user that all reviewers share, and of their workspace. */
export const REVIEW = "review";

/** Whether this is the reviewers' user, and the setting that lets them in is gone. */
export const loginIsGone = (userId: string) =>
  userId === REVIEW && !env.REVIEW_LOGIN;

const MOST_TRIES = 5;
const STRETCH = 15 * 60_000;

const typed = z.object({
  username: z.string().max(200),
  password: z.string().max(200),
});

/**
 * A username and a password for the people of the payment company who look at
 * the site. It is there only while REVIEW_LOGIN is set. A plain SHA-256 is
 * enough for that one: scripts/review-login.mjs makes the password from 18
 * random bytes, and nobody can try them all.
 */
export const review = () =>
  ({
    id: "review",
    endpoints: {
      signInReview: createAuthEndpoint(
        "/sign-in/review",
        {
          method: "POST",
          use: [formCsrfMiddleware],
          // For the browser's side. What was sent is checked below, after the
          // setting: without that, every body gets the same answer.
          metadata: { $Infer: { body: {} as z.infer<typeof typed> } },
        },
        async (ctx) => {
          if (!env.REVIEW_LOGIN) throw new APIError("NOT_FOUND");
          const { data: sent } = typed.safeParse(ctx.body);
          if (!sent) throw new APIError("BAD_REQUEST");
          // One time for both, or the count of another stretch could be cleared.
          const now = new Date();
          // For the whole site, whoever asks from wherever. Before the
          // comparison, or many at once could all be compared.
          const place = { key: REVIEW, most: MOST_TRIES };
          if (!(await takePlaces([place], STRETCH, now)))
            throw new APIError("TOO_MANY_REQUESTS", { code: "WAIT" });
          const hash = createHash("sha256")
            .update(`${sent.username}:${sent.password}`)
            .digest();
          if (!timingSafeEqual(hash, Buffer.from(env.REVIEW_LOGIN, "hex")))
            throw new APIError("UNAUTHORIZED", { code: "WRONG" });
          await clearPlaces(REVIEW, STRETCH, now);
          const reviewer = await makeShop();
          // As for a real workspace: the orders page offers to try again.
          await seedSampleShop(REVIEW).catch((e) => logError("sample shop", e));
          const session =
            await ctx.context.internalAdapter.createSession(REVIEW);
          await setSessionCookie(ctx, { session, user: reviewer });
          return ctx.json({ ok: true });
        },
      ),
    },
  }) satisfies BetterAuthPlugin;

/** The reviewer, with whatever of them and their shop was not there. */
const makeShop = () =>
  authTransaction(async (tx) => {
    // One at a time. Any admin may delete the shop, so it can be gone again.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${REVIEW}))`);
    const createdAt = new Date();
    await tx
      .insert(user)
      .values({
        id: REVIEW,
        name: "Reviewer",
        // Nobody can have an address that ends like this, so no mail goes out.
        email: "review@review.invalid",
        createdAt,
      })
      .onConflictDoNothing({ target: user.id });
    await tx
      .insert(organization)
      .values({
        id: REVIEW,
        name: "Review shop",
        // Others choose theirs, and one of them could have taken "review".
        slug: randomUUID(),
        createdAt,
      })
      .onConflictDoNothing({ target: organization.id });
    await tx
      .insert(member)
      .values({
        id: randomUUID(),
        organizationId: REVIEW,
        userId: REVIEW,
        role: "admin",
        askMail: false,
        createdAt,
      })
      .onConflictDoNothing({ target: member.userId });
    const [reviewer] = await tx.select().from(user).where(eq(user.id, REVIEW));
    return reviewer;
  });
