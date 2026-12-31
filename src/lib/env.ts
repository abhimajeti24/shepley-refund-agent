import { z } from "zod";

/** No real money moves with these. Everything but the plans takes no others. */
export const isTestKey = (keyId: string) => keyId.startsWith("rzp_test_");
/** Real money moves with these. Only the plans take them, and only on the live site. */
export const isLiveKey = (keyId: string) => keyId.startsWith("rzp_live_");

/** An empty one counts as not set, as in a copy of .env.example. So do spaces. */
const setting = z
  .string()
  .optional()
  .transform((value) => (value?.trim() ? value : undefined));

/** The app that the owner made in Shopify for one store. */
const word = z.string().regex(/^\S+$/);
const Apps = z.record(
  // The form that `pnpm invite` takes. It goes into the addresses we call.
  z.string().regex(/^[a-z0-9][a-z0-9-]*\.myshopify\.com$/),
  z.object({ id: word, secret: word }),
);
/** By the address of the store. Null for a text of another form. */
function appsIn(text: string) {
  try {
    return new Map(Object.entries(Apps.parse(JSON.parse(text))));
  } catch {
    return null;
  }
}

const schema = z
  .object({
    DATABASE_URL: z.string().min(1),
    AUTH_DATABASE_URL: z.string().min(1),
    BETTER_AUTH_SECRET: z.string().min(32),
    BETTER_AUTH_URL: z.url(),
    MAIL_TRANSPORT: z.enum(["file", "resend"]),
    MAIL_FILE: z.string().min(1).optional(),
    RESEND_API_KEY: z.string().min(1).optional(),
    MAIL_FROM: z.string().min(1).optional(),
    /** Whether a paying shop's cases may ask the model, which costs money. */
    LIVE_MODEL: z.enum(["off", "on"]).default("off"),
    /** Two test keys may stand alone, for the refund tests. Plans need all four. */
    RAZORPAY_KEY_ID: setting,
    RAZORPAY_KEY_SECRET: setting,
    RAZORPAY_WEBHOOK_SECRET: setting,
    RAZORPAY_TEAM_PLAN: setting,
    /** Stands in for Razorpay in the browser tests. */
    RAZORPAY_API: setting,
    /** The apps of the stores that may connect. */
    SHOPIFY_APPS: setting.transform((text, ctx) => {
      const apps = text === undefined ? undefined : appsIn(text);
      if (apps !== null) return apps;
      // Without what Zod says, which names the store.
      ctx.addIssue({
        code: "custom",
        message:
          "must be JSON with the id and the secret of each store's app, by the store's address in small letters",
      });
      return z.NEVER;
    }),
    /** What the stores' tokens are encrypted with. */
    SHOPIFY_TOKEN_KEY: setting,
    /** Stands in for Shopify in the tests. */
    SHOPIFY_API: setting,
    /** Who runs the site, for everyone to read. Production needs all four. */
    CONTACT_NAME: setting,
    CONTACT_EMAIL: setting,
    CONTACT_PHONE: setting,
    CONTACT_ADDRESS: setting,
    /**
     * The hash of the username and password for the payment company's reviewers.
     * Without it there is no such login, and whoever used it is signed out.
     */
    REVIEW_LOGIN: setting,
    VERCEL_ENV: z.string().optional(),
  })
  .superRefine((e, ctx) => {
    const refuse = (name: keyof typeof e, message: string) =>
      ctx.addIssue({ code: "custom", path: [name], message });
    const keys = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"] as const;
    const plan = ["RAZORPAY_WEBHOOK_SECRET", "RAZORPAY_TEAM_PLAN"] as const;
    const all = [...keys, ...plan];
    const set = all.filter((name) => e[name]);
    const live = isLiveKey(e.RAZORPAY_KEY_ID ?? "");
    if (set.length)
      for (const name of live || plan.some((n) => e[n]) ? all : keys)
        if (!e[name]) refuse(name, `needed with ${set.join(" and ")}`);
    if (live && e.VERCEL_ENV !== "production")
      refuse("RAZORPAY_KEY_ID", "a live key is for the live site alone");
    if (e.RAZORPAY_KEY_ID && !live && !isTestKey(e.RAZORPAY_KEY_ID))
      refuse(
        "RAZORPAY_KEY_ID",
        "must begin with rzp_test_, or with rzp_live_ on the live site",
      );
    if (e.RAZORPAY_WEBHOOK_SECRET && e.RAZORPAY_WEBHOOK_SECRET.length < 32)
      refuse("RAZORPAY_WEBHOOK_SECRET", "must have 32 characters or more");
    if (e.RAZORPAY_TEAM_PLAN && !/^plan_\w+$/.test(e.RAZORPAY_TEAM_PLAN))
      refuse("RAZORPAY_TEAM_PLAN", "must begin with plan_");
    if (e.SHOPIFY_APPS && !e.SHOPIFY_TOKEN_KEY)
      refuse("SHOPIFY_TOKEN_KEY", "needed with SHOPIFY_APPS");
    if (e.SHOPIFY_TOKEN_KEY && !e.SHOPIFY_APPS)
      refuse("SHOPIFY_APPS", "needed with SHOPIFY_TOKEN_KEY");
    if (e.SHOPIFY_TOKEN_KEY && !/^[\da-f]{64}$/i.test(e.SHOPIFY_TOKEN_KEY))
      refuse("SHOPIFY_TOKEN_KEY", "must be 64 hex digits");
    for (const name of ["RAZORPAY_API", "SHOPIFY_API"] as const) {
      const standIn = e[name];
      if (!standIn) continue;
      // To the end: http://localhost:1@example.com is an address at example.com.
      if (!/^http:\/\/localhost:\d+$/.test(standIn))
        refuse(name, "must be http://localhost: and a port");
      if (e.VERCEL_ENV) refuse(name, "must not be set on Vercel");
    }

    if (e.REVIEW_LOGIN && !/^[\da-f]{64}$/i.test(e.REVIEW_LOGIN))
      refuse("REVIEW_LOGIN", "must be 64 hex digits");

    // Whoever reaches a deployment, a preview too, and pays with a test card
    // would have the model for nothing. "development" is `vercel dev`.
    if (
      e.VERCEL_ENV &&
      e.VERCEL_ENV !== "development" &&
      e.LIVE_MODEL === "on" &&
      e.RAZORPAY_KEY_ID &&
      isTestKey(e.RAZORPAY_KEY_ID)
    )
      refuse("LIVE_MODEL", "must be off while payments are a test");

    if (e.VERCEL_ENV === "production") {
      for (const name of [
        "CONTACT_NAME",
        "CONTACT_EMAIL",
        "CONTACT_PHONE",
        "CONTACT_ADDRESS",
      ] as const)
        if (!e[name]) refuse(name, "needed in production");
      // The site's own host or a parent of it, so that no private mailbox is
      // shown by accident. An address that is no URL was refused above.
      const site = URL.canParse(e.BETTER_AUTH_URL)
        ? new URL(e.BETTER_AUTH_URL).hostname
        : "";
      const [, host] = e.CONTACT_EMAIL?.match(/^[^\s@]+@([^\s@]+)$/) ?? [];
      if (
        e.CONTACT_EMAIL &&
        !(host && `.${site}`.endsWith(`.${host.toLowerCase()}`))
      )
        refuse("CONTACT_EMAIL", "must be a mailbox at the site's own address");
    }

    // Better Auth marks the session cookie Secure only on an https address.
    if (
      e.VERCEL_ENV === "production" &&
      !e.BETTER_AUTH_URL.startsWith("https://")
    )
      ctx.addIssue({
        code: "custom",
        path: ["BETTER_AUTH_URL"],
        message: "must be https in production",
      });
    const need = (name: "MAIL_FILE" | "RESEND_API_KEY" | "MAIL_FROM") => {
      if (!e[name])
        ctx.addIssue({
          code: "custom",
          path: [name],
          message: `needed when MAIL_TRANSPORT is ${e.MAIL_TRANSPORT}`,
        });
    };
    if (e.MAIL_TRANSPORT === "resend") {
      need("RESEND_API_KEY");
      need("MAIL_FROM");
      // The owner's own mails would arrive, and nobody else's: that looks fine
      // until someone who was invited waits for a link.
      if (
        e.VERCEL_ENV === "production" &&
        /@resend\.dev\s*>?\s*$/i.test(e.MAIL_FROM ?? "")
      )
        refuse(
          "MAIL_FROM",
          "must not be Resend's shared address, which reaches only its owner",
        );
    } else {
      need("MAIL_FILE");
      if (e.VERCEL_ENV === "production")
        ctx.addIssue({
          code: "custom",
          path: ["MAIL_TRANSPORT"],
          message: "must be resend in production",
        });
    }
  });

export type Env = z.infer<typeof schema>;

/** Throws one error naming every bad variable. Values never appear in it. */
export function loadEnv(source: Record<string, string | undefined>): Env {
  const result = schema.safeParse(source);
  if (result.success) return result.data;
  const problems = result.error.issues.map(
    (issue) => `${issue.path.join(".")}: ${issue.message}`,
  );
  throw new Error(`Environment is not valid.\n${problems.join("\n")}`);
}

export const env = loadEnv(process.env);

/**
 * Whether any shop can be worked by a model here. It takes the switch and a key,
 * and the public pages say which it is, so both ask this.
 */
export const modelOn = () =>
  env.LIVE_MODEL === "on" && Boolean(process.env.ANTHROPIC_API_KEY);

/**
 * Whether whoever starts Team pays with real money. The pages say which it is,
 * and a subscription counts only where it was made with the same kind of keys.
 */
export const paymentsAre = (): "test" | "live" =>
  isLiveKey(env.RAZORPAY_KEY_ID ?? "") ? "live" : "test";
