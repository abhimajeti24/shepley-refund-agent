import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { magicLink, organization } from "better-auth/plugins";
import { closedPaths, connectPlugins } from "@/connect/plugins";
import * as schema from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { guestLimits } from "@/guest/limits";
import { guest } from "@/guest/plugin";
import { env } from "@/lib/env";
import { logError, logNoAddress } from "@/lib/log";
import { product } from "@/lib/product";
import { review } from "@/review/plugin";
import { seedSampleShop } from "@/shop/seed";
import { LINK_MINUTES, mailLink } from "./link-mail";
import { ac, workspaceRoles } from "./roles";
import { invitedFor } from "./store-invite";

const DAY = 60 * 60 * 24;

export const auth = betterAuth({
  appName: product.name,
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(authDb, { provider: "pg", schema }),
  session: { expiresIn: 7 * DAY, updateAge: DAY },
  user: {
    additionalFields: {
      // Only the guest plugin sets it: no request can.
      guest: {
        type: "boolean",
        required: false,
        defaultValue: false,
        input: false,
      },
    },
  },
  rateLimit: {
    enabled: true,
    // Serverless functions do not share memory.
    storage: "database",
    customRules: {
      // Public pages ask this on load, and a count would store the address of
      // someone who only looked.
      "/get-session": false,
      "/sign-in/magic-link": { window: 60, max: 3 },
      // The library deletes a count once it is older than its longest window,
      // whoever wrote it. This one of a day also keeps the day's mails counted,
      // in src/lib/counted.ts.
      "/guest": { window: DAY, max: guestLimits.perDay },
    },
  },
  // The app uses none of them. The first two look for someone with the address
  // they are given, so an admin could tell by the time they take who has an
  // account. The third would let someone whose role was lowered leave, and come
  // back with a better one if they hold a second invitation that was never used.
  // With the fourth two admins could make each other viewers at the same moment,
  // and the shop had none. The last one deletes a workspace, and leaves its runs
  // and its subscription at Razorpay going: src/leaving/close.ts ends both.
  // This refuses requests only: a call from our own code would still get through.
  disabledPaths: [
    "/organization/invite-member",
    "/organization/remove-member",
    "/organization/leave",
    "/organization/update-member-role",
    "/organization/delete",
    ...closedPaths,
  ],
  telemetry: { enabled: false },
  // Its own messages include whole queries, with session tokens and emails, and
  // the addresses of AI apps.
  logger: {
    log: (_level, message, ...details) =>
      logNoAddress(
        "sign-in",
        details.find((d) => d instanceof Error) ?? message,
      ),
  },
  // Hands unexpected errors to the route, which logs them the same way.
  onAPIError: {
    throw: true,
    // Where a browser ends that an AI app sent here with something wrong.
    errorURL: `${new URL(env.BETTER_AUTH_URL).origin}/connect`,
  },
  // The library turns these off when NODE_ENV is "test", which would leave them untested.
  advanced: { disableOriginCheck: false, disableCSRFCheck: false },
  plugins: [
    magicLink({
      expiresIn: LINK_MINUTES * 60,
      storeToken: "hashed",
      sendMagicLink: ({ email, url }) => mailLink(email, url),
    }),
    organization({
      ac,
      roles: workspaceRoles,
      creatorRole: "admin",
      // There is no way to switch workspaces yet. A unique index on the member
      // table holds this too, for two requests at the same moment.
      organizationLimit: 1,
      organizationHooks: {
        beforeCreateOrganization: async ({ organization, user }) => {
          // Theirs is made by openStore. This way would give them a sample shop.
          if (await invitedFor(user.email))
            throw new APIError("FORBIDDEN", { code: "STORE" });
          const name = organization.name?.trim() ?? "";
          if (!name || name.length > 60)
            throw new APIError("BAD_REQUEST", { message: "name: 1 to 60" });
          return { data: { ...organization, name } };
        },
        // The workspace already exists here. If the shop cannot be filled, the
        // orders page offers to try again, so this must not fail the request.
        afterCreateOrganization: ({ organization }) =>
          seedSampleShop(organization.id).catch((e) =>
            logError("sample shop", e),
          ),
      },
    }),
    passkey({
      rpID: new URL(env.BETTER_AUTH_URL).hostname,
      rpName: product.name,
      origin: new URL(env.BETTER_AUTH_URL).origin,
    }),
    guest(),
    review(),
    ...connectPlugins,
  ],
});
