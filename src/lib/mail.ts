import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Resend } from "resend";
import { type Env, env } from "./env";

type Mail = {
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
 */
export async function sendMail(mail: Mail): Promise<void> {
  if (env.MAIL_TRANSPORT === "file") {
    const file = env.MAIL_FILE as string;
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, `${JSON.stringify(mail)}\n`);
    return;
  }
  const { key, ...message } = mail;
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
