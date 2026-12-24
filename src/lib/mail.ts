import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { Resend } from "resend";
import { type Env, env } from "./env";

type Mail = { to: string; subject: string; text: string };

/** Resend's shared address sends only to the person whose account it is. */
export const onlyReachesOwner = ({
  MAIL_TRANSPORT,
  MAIL_FROM,
}: Pick<Env, "MAIL_TRANSPORT" | "MAIL_FROM"> = env) =>
  MAIL_TRANSPORT === "resend" &&
  /[@.]resend\.dev>?$/i.test((MAIL_FROM ?? "").trim());

/** Throws if the mail was not accepted, so the caller never claims it was sent. */
export async function sendMail(mail: Mail): Promise<void> {
  if (env.MAIL_TRANSPORT === "file") {
    const file = env.MAIL_FILE as string;
    await mkdir(dirname(file), { recursive: true });
    await appendFile(file, `${JSON.stringify(mail)}\n`);
    return;
  }
  const { error } = await new Resend(env.RESEND_API_KEY).emails.send({
    from: env.MAIL_FROM as string,
    ...mail,
  });
  if (error) throw new Error(`mail was not accepted: ${error.name}`);
}
