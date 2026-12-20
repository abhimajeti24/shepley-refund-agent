import { passkey } from "@better-auth/passkey";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { magicLink, organization } from "better-auth/plugins";
import * as schema from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { env } from "@/lib/env";
import { sendMail } from "@/lib/mail";
import { product } from "@/lib/product";
import { ac, workspaceRoles } from "./roles";

const LINK_MINUTES = 10;
const DAY = 60 * 60 * 24;

export const auth = betterAuth({
  appName: product.name,
  baseURL: env.BETTER_AUTH_URL,
  secret: env.BETTER_AUTH_SECRET,
  database: drizzleAdapter(authDb, { provider: "pg", schema }),
  session: { expiresIn: 7 * DAY, updateAge: DAY },
  rateLimit: {
    enabled: true,
    // Serverless functions do not share memory.
    storage: "database",
    customRules: { "/sign-in/magic-link": { window: 60, max: 3 } },
  },
  telemetry: { enabled: false },
  // The library turns these off when NODE_ENV is "test", which would leave them untested.
  advanced: { disableOriginCheck: false, disableCSRFCheck: false },
  plugins: [
    magicLink({
      expiresIn: LINK_MINUTES * 60,
      storeToken: "hashed",
      sendMagicLink: ({ email, url }) =>
        sendMail({
          to: email,
          subject: `Your ${product.name} sign-in link`,
          text: [
            `Open this link to sign in to ${product.name}:`,
            url,
            `It works once, for ${LINK_MINUTES} minutes.`,
            "If you did not ask for it, you can ignore this email.",
          ].join("\n\n"),
        }),
    }),
    organization({
      ac,
      roles: workspaceRoles,
      creatorRole: "admin",
      organizationLimit: 5,
    }),
    passkey({
      rpID: new URL(env.BETTER_AUTH_URL).hostname,
      rpName: product.name,
      origin: new URL(env.BETTER_AUTH_URL).origin,
    }),
  ],
});
