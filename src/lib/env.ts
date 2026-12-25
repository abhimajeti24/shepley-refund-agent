import { z } from "zod";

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
    /** Whether a case without a recording may ask the model, which costs money. */
    LIVE_MODEL: z.enum(["off", "on"]).default("off"),
    VERCEL_ENV: z.string().optional(),
  })
  .superRefine((e, ctx) => {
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
