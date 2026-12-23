import { asc, desc, eq, sql } from "drizzle-orm";
import { member } from "@/db/auth-schema";
import { authDb } from "@/db/client";
import { dropData } from "@/lib/log";
import { hasRole, type Role } from "./roles";
import { auth } from "./server";

export type Member = {
  userId: string;
  workspaceId: string;
  role: Role;
  /** Set only for a guest. */
  guest?: true;
};

const status = { signed_out: 401, no_workspace: 403, forbidden: 403 } as const;

export class AuthError extends Error {
  readonly status: 401 | 403;
  constructor(readonly code: keyof typeof status) {
    super(code);
    this.name = "AuthError";
    this.status = status[code];
  }
}

/**
 * Who is asking, and for which workspace. The membership row is read on every
 * call, so removing someone or changing their role applies to their next request.
 * The session only says which workspace they prefer; membership decides.
 */
export async function requireMember(
  headers: Headers,
  min: Role = "viewer",
): Promise<Member> {
  const current = await auth.api.getSession({ headers }).catch(dropData);
  if (!current) throw new AuthError("signed_out");
  const preferred = current.session.activeOrganizationId ?? "";
  const [row] = await authDb
    .select({ workspaceId: member.organizationId, role: member.role })
    .from(member)
    .where(eq(member.userId, current.user.id))
    .orderBy(
      desc(sql`${member.organizationId} = ${preferred}`),
      asc(member.createdAt),
    )
    .limit(1)
    .catch(dropData);
  if (!row) throw new AuthError("no_workspace");
  if (!hasRole(row.role, min)) throw new AuthError("forbidden");
  return {
    userId: current.user.id,
    ...row,
    ...(current.user.guest && { guest: true }),
  };
}
