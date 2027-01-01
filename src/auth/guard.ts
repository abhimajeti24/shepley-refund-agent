import { and, asc, desc, eq, sql } from "drizzle-orm";
import { former, member } from "@/db/auth-schema";
import { type AuthTx, authDb } from "@/db/client";
import { dropData } from "@/lib/log";
import { loginIsGone } from "@/review/plugin";
import { hasRole, type Role } from "./roles";
import { auth } from "./server";

export type Member = {
  userId: string;
  workspaceId: string;
  role: Role;
  /** Set only for a guest. */
  guest?: true;
};

const status = {
  signed_out: 401,
  no_workspace: 403,
  forbidden: 403,
  /** Signed in too long ago for what they asked. */
  stale: 401,
} as const;

export class AuthError extends Error {
  readonly status: 401 | 403;
  constructor(readonly code: keyof typeof status) {
    super(code);
    this.name = "AuthError";
    this.status = status[code];
  }
}

/**
 * Whether someone signed in within the last 24 hours. Renewing a session moves
 * its other dates and never this one.
 */
export const isFresh = (session: { createdAt: Date | string }) =>
  Date.now() - new Date(session.createdAt).getTime() < 24 * 3_600_000;

/**
 * Who is signed in, or null. The one place that asks the library: a reviewer
 * is nobody once their login is gone, whatever cookie they still have.
 */
export async function openSession(headers: Headers, renew = true) {
  const current = await auth.api
    .getSession({ headers, query: { disableRefresh: !renew } })
    .catch(dropData);
  return current && !loginIsGone(current.user.id) ? current : null;
}

/**
 * The workspace somebody is in now, and their role in it. Of several the one
 * they prefer, or else the oldest. Undefined when they are in none.
 */
export async function membershipOf(userId: string, preferred = "") {
  const [row] = await authDb
    .select({ workspaceId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, userId))
    .orderBy(
      desc(sql`${member.organizationId} = ${preferred}`),
      asc(member.createdAt),
    )
    .limit(1)
    .catch(dropData);
  // Without it the type says that there is always one.
  return row as typeof row | undefined;
}

/**
 * Who is asking, and for which workspace. The membership row is read on every
 * call, so removing someone or changing their role applies to their next request.
 * The session only says which workspace they prefer; membership decides.
 * `fresh` is for the settings: it takes a sign-in from the last 24 hours.
 */
export async function requireMember(
  headers: Headers,
  min: Role = "viewer",
  { fresh = false }: { fresh?: boolean } = {},
): Promise<Member> {
  // One from the last 24 hours is never due to be renewed, and an older one is
  // refused. Renewed inside a call of an AI app's sign-in, it would end that call
  // in an error: the library goes on with the app's request at that moment.
  const current = await openSession(headers, !fresh);
  if (!current) throw new AuthError("signed_out");
  const row = await membershipOf(
    current.user.id,
    current.session.activeOrganizationId ?? "",
  );
  if (!row) throw new AuthError("no_workspace");
  if (!hasRole(row.role, min)) throw new AuthError("forbidden");
  if (fresh && !isFresh(current.session)) throw new AuthError("stale");
  return {
    userId: current.user.id,
    ...row,
    ...(current.user.guest && { guest: true }),
  };
}

/**
 * Whether they were taken out of this workspace, or left it, since they were let
 * in. For a press that waited: `requireMember` was before the wait.
 */
export async function hasLeft(
  { userId, workspaceId }: Member,
  /** The transaction that asks, or it would need a second connection. */
  tx: Pick<AuthTx, "select"> = authDb,
): Promise<boolean> {
  const found = await tx
    .select({ userId: former.userId })
    .from(former)
    .where(
      and(eq(former.organizationId, workspaceId), eq(former.userId, userId)),
    )
    .catch(dropData);
  return found.length > 0;
}
