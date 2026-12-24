import { eq } from "drizzle-orm";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";
import { organization } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { dropData } from "@/lib/log";
import { HOME } from "@/lib/return-path";
import { AuthError, isFresh, type Member, requireMember } from "./guard";
import { auth } from "./server";

// One lookup per request, however many parts of the page ask.
const lookup = cache(async (): Promise<Member | AuthError> => {
  try {
    return await requireMember(await headers());
  } catch (e) {
    if (e instanceof AuthError) return e;
    throw e;
  }
});

const currentSession = cache(async () =>
  auth.api.getSession({ headers: await headers() }).catch(dropData),
);
export const currentUser = async () => (await currentSession())?.user;

/** Whether this sign-in is recent enough to change settings, as `fresh` asks. */
export async function signedInLately(): Promise<boolean> {
  const current = await currentSession();
  return current !== null && isFresh(current.session);
}
/** Where someone signs in once more, and comes back to this page. */
export const signInAgain = (path: string) =>
  `/sign-in?next=${encodeURIComponent(path)}&again=1`;

/** The member looking at a page. Anyone else is sent to the screen that helps them. */
export async function pageMember(path: string): Promise<Member> {
  const found = await lookup();
  if (!(found instanceof AuthError)) return found;
  if (found.code === "signed_out")
    redirect(`/sign-in?next=${encodeURIComponent(path)}`);
  if (found.code === "no_workspace") redirect("/welcome");
  notFound();
}

/**
 * For an action that was refused. Someone signed out since the screen loaded, as
 * when a guest shop closes, goes to sign-in. So does someone who signed in too
 * long ago, and comes back to `path`. Too small a role returns.
 */
export function turnAway(e: unknown, path = HOME): void {
  if (!(e instanceof AuthError)) throw e;
  if (e.code === "signed_out") redirect("/sign-in");
  if (e.code === "stale") redirect(signInAgain(path));
}

/** The member, or null. The page itself does the sending away. */
export const currentMember = cache(async () => {
  const found = await lookup();
  return found instanceof AuthError ? null : found;
});

/** The workspace's name, or null. The page itself does the sending away. */
export const currentWorkspace = cache(async () => {
  const found = await lookup();
  if (found instanceof AuthError) return null;
  const [row] = await authDb
    .select({ name: organization.name })
    .from(organization)
    .where(eq(organization.id, found.workspaceId))
    .catch(dropData);
  return row ?? null;
});
