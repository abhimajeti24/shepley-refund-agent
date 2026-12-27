import { createHmac } from "node:crypto";
import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Resend } from "resend";
import { takePlaces } from "./counted";
import { type Env, env } from "./env";

type Mail = {
  /** A sign-in link, or a case that waits. Links may use the whole day's mails. */
  about: "link" | "case";
  to: string;
  subject: string;
  text: string;
  /** The same for every try at one mail, so that a repeat sends no second. */
  key?: string;
};

/** The answer was no, and would be again. */
export class MailRefused extends Error {
  constructor(why: string) {
    super(`mail was not accepted: ${why}`);
    this.name = "MailRefused";
  }
}
/** What Resend answers when a later try may work. No answer is an `application_error` too. */
const mayWorkLater = new Set([
  "rate_limit_exceeded",
  "concurrent_idempotent_requests",
  "application_error",
  "internal_server_error",
]);
/** How long a mail that can safely be repeated waits for its answer. */
const KEYED_WAIT = 10_000;

/**
 * What the whole site sends in a UTC day. Resend's free plan takes 100. Mails
 * about cases stop at 70, so that they cannot use up the sign-in links. One
 * address gets 10 links, so that asking again and again fills neither a mailbox
 * nor the day.
 */
export const mailLimits = { aDay: 100, forCases: 70, linksToOne: 10 } as const;
const DAY = 86_400_000;
/** Stands for an address where links are counted. Without the secret nobody can try which one it is. */
const codeOf = (address: string) =>
  createHmac("sha256", env.BETTER_AUTH_SECRET)
    .update(address.toLowerCase())
    .digest("hex");

/** Resend's shared address sends only to the person whose account it is. */
export const onlyReachesOwner = ({
  MAIL_TRANSPORT,
  MAIL_FROM,
}: Pick<Env, "MAIL_TRANSPORT" | "MAIL_FROM"> = env) =>
  MAIL_TRANSPORT === "resend" &&
  /[@.]resend\.dev>?$/i.test((MAIL_FROM ?? "").trim());

/**
 * Throws if the mail was not accepted, so the caller never claims it was sent:
 * `MailRefused` when no repeat can change that, another error when one may.
 * Every try takes a place among the day's mails, and one that fails keeps it.
 */
export async function sendMail({ about, ...mail }: Mail): Promise<void> {
  // Reaches nobody, so it is not counted.
  if (env.MAIL_TRANSPORT === "file") {
    const file = env.MAIL_FILE as string;
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, `${JSON.stringify(mail)}\n`);
    return;
  }
  const { key, ...message } = mail;
  // The ending is reserved, so nobody has such an address. Guests' made-up ones end in it.
  if (/\.invalid$/i.test(message.to)) throw new MailRefused("no such address");
  const places =
    about === "link"
      ? [
          { key: "mail", most: mailLimits.aDay },
          { key: `link:${codeOf(message.to)}`, most: mailLimits.linksToOne },
        ]
      : [{ key: "mail", most: mailLimits.forCases }];
  if (!(await takePlaces(places, DAY)))
    throw new MailRefused("no place left today");
  const resend = new Resend(env.RESEND_API_KEY);
  // With RESEND_DEBUG set it logs every refusal, and those can name the address.
  Reflect.set(resend, "debug", false);
  const { data, error } = await resend.emails.send(
    { from: env.MAIL_FROM as string, ...message },
    key
      ? { idempotencyKey: key, signal: AbortSignal.timeout(KEYED_WAIT) }
      : undefined,
  );
  // The second: an earlier try went out, with words from before a release.
  if (data || error?.name === "invalid_idempotent_request") return;
  // Without a name it is the answer of something in between.
  const why = error?.name;
  if (why && !mayWorkLater.has(why)) throw new MailRefused(why);
  throw new Error(`mail was not accepted: ${why ?? "no reason given"}`);
}
