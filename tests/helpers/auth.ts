import { randomInt, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { GET, POST } from "@/app/api/auth/[...all]/route";
import type { Role } from "@/auth/roles";
import { env } from "@/lib/env";
import { owner } from "./db";

export const newEmail = (name = "person") =>
  `${name}-${randomUUID()}@example.com`;
/** Rate limits count per address, so every helper call comes from a new one. */
export const newAddress = () =>
  `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

export function post(path: string, body: unknown, headers = new Headers()) {
  const h = new Headers(headers);
  h.set("content-type", "application/json");
  h.set("origin", env.BETTER_AUTH_URL);
  if (!h.has("x-forwarded-for")) h.set("x-forwarded-for", newAddress());
  return POST(
    new Request(`${env.BETTER_AUTH_URL}/api/auth${path}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify(body),
    }),
  );
}

export async function lastMailTo(email: string) {
  const lines = (await readFile(env.MAIL_FILE as string, "utf8"))
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l) as { to: string; subject: string; text: string });
  const mail = lines.findLast((m) => m.to === email);
  if (!mail) throw new Error(`no mail to ${email}`);
  return mail;
}

/** Asks for a sign-in link the way the sign-in page does, and reads it from the outbox. */
export async function requestLink(email: string): Promise<string> {
  const res = await post("/sign-in/magic-link", {
    email,
    callbackURL: "/shop",
    errorCallbackURL: "/sign-in",
  });
  if (!res.ok)
    throw new Error(`link request: ${res.status} ${await res.text()}`);
  const url = (await lastMailTo(email)).text.match(/https?:\S+/)?.[0];
  if (!url) throw new Error("no link in the mail");
  return url;
}

/** Does what the button on the link's page does. */
export const openLink = (url: string) =>
  GET(
    new Request(
      `${env.BETTER_AUTH_URL}/api/auth/magic-link/verify${new URL(url).search}`,
      { headers: { "x-forwarded-for": newAddress() } },
    ),
  );

export const getSession = (headers: Headers) =>
  GET(new Request(`${env.BETTER_AUTH_URL}/api/auth/get-session`, { headers }));

export async function signIn(email: string): Promise<Headers> {
  const res = await openLink(await requestLink(email));
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
  if (!cookie) throw new Error(`no cookie: ${res.headers.get("location")}`);
  return new Headers({ cookie });
}

export async function createWorkspace(headers: Headers, name: string) {
  const res = await post(
    "/organization/create",
    { name, slug: randomUUID() },
    headers,
  );
  if (!res.ok) throw new Error(`workspace: ${res.status} ${await res.text()}`);
  return { workspaceId: (await res.json()).id as string, headers };
}

/** Someone in this shop, added the way a version from before the column does it. */
export async function person(
  ws: string,
  role: Role,
  { guest = false, off = false } = {},
) {
  const [userId, email] = [randomUUID(), newEmail(role)];
  await owner.query(
    `insert into auth."user" (id, name, email, guest) values ($1, 'P', $2, $3)`,
    [userId, email, guest],
  );
  await owner.query(
    `insert into auth.member (id, organization_id, user_id, role, created_at)
     values ($1, $2, $1, $3, now())`,
    [userId, ws, role],
  );
  if (off)
    await owner.query(
      "update auth.member set ask_mail = false where user_id = $1",
      [userId],
    );
  return { userId, email };
}
