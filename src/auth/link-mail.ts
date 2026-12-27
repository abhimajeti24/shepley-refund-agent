import { waitUntil } from "@vercel/functions";
import { and, eq } from "drizzle-orm";
import { invite, user } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { env } from "@/lib/env";
import { dropData, logError } from "@/lib/log";
import { sendMail } from "@/lib/mail";
import { product } from "@/lib/product";

export const LINK_MINUTES = 10;

/** Someone with an account that is no guest's, or someone invited. */
export async function mayGetLink(email: string): Promise<boolean> {
  // Both tables hold every address in small letters.
  const address = email.toLowerCase();
  const found = await authDb
    .select({ email: user.email })
    .from(user)
    .where(and(eq(user.email, address), eq(user.guest, false)))
    .union(
      authDb
        .select({ email: invite.email })
        .from(invite)
        .where(eq(invite.email, address)),
    )
    .catch(dropData);
  return found.length > 0;
}

/**
 * With the file transport it writes the mail at once, for anyone. With Resend
 * it returns before anything is looked up, and only someone who may get a link
 * gets one. So neither the answer nor its time says who that is, and a failure
 * is only logged.
 */
export async function mailLink(email: string, url: string): Promise<void> {
  const send = () =>
    sendMail({
      about: "link",
      // The address that was looked up, not the way it was typed.
      to: email.toLowerCase(),
      subject: `Your ${product.name} sign-in link`,
      // Mail scanners open every link, and opening the library's own would use
      // it up. So the mail leads to a page whose button does it.
      text: [
        `Open this link to sign in to ${product.name}:`,
        `${env.BETTER_AUTH_URL}/sign-in/link${new URL(url).search}`,
        `It works once, for ${LINK_MINUTES} minutes.`,
        "If you did not ask for it, you can ignore this email.",
      ].join("\n\n"),
    });
  if (env.MAIL_TRANSPORT === "file") return send();
  waitUntil(
    // Looked up before `sendMail`, so that a stranger's try takes no place
    // among the mails of the day.
    mayGetLink(email)
      .then((may) => (may ? send() : undefined))
      .catch((e) => logError("sign-in link", e)),
  );
}
