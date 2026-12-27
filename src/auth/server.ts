import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { APIError } from "better-auth/api";
import { magicLink, organization } from "better-auth/plugins";
import * as schema from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { guestLimits } from "@/guest/limits";
import { guest } from "@/guest/plugin";
import { env } from "@/lib/env";
import { logError } from "@/lib/log";
import { sendMail } from "@/lib/mail";
import { product } from "@/lib/product";
import { seedSampleShop } from "@/shop/seed";
import { ac, workspaceRoles } from "./roles";

const LINK_MINUTES = 10;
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
      "/guest": { window: DAY, max: guestLimits.perDay },
    },
  },
  telemetry: { enabled: false },
  // Its own messages include whole queries, with session tokens and emails.
  logger: {
    log: (_level, message, ...details) =>
      logError("sign-in", details.find((d) => d instanceof Error) ?? message),
  },
  // Hands unexpected errors to the route, which logs them the same way.
  onAPIError: { throw: true },
  // The library turns these off when NODE_ENV is "test", which would leave them untested.
  advanced: { disableOriginCheck: false, disableCSRFCheck: false },
  plugins: [
    magicLink({
      expiresIn: LINK_MINUTES * 60,
      storeToken: "hashed",
      // Mail scanners open every link, and opening this one would use it up. So
      // the mail leads to a page whose button does it.
      sendMagicLink: ({ email, url }) =>
        sendMail({
          about: "link",
          to: email,
          subject: `Your ${product.name} sign-in link`,
          text: [
            `Open this link to sign in to ${product.name}:`,
            `${env.BETTER_AUTH_URL}/sign-in/link${new URL(url).search}`,
            `It works once, for ${LINK_MINUTES} minutes.`,
            "If you did not ask for it, you can ignore this email.",
          ].join("\n\n"),
        }),
    }),
    organization({
      ac,
      roles: workspaceRoles,
      creatorRole: "admin",
      // There is no way to switch workspaces yet. A unique index on the member
      // table holds this too, for two requests at the same moment.
      organizationLimit: 1,
      organizationHooks: {
        beforeCreateOrganization: async ({ organization }) => {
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
  ],
});
